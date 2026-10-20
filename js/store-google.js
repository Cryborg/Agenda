// Synchronisation avec Google Agenda : connexion OAuth dans le navigateur et
// appels REST à l'API Calendar v3. Aucun serveur, deux façons de se connecter :
// - sans secret client : Google Identity Services, flux "token". Jeton d'accès
//   d'une heure, à redemander par un clic ;
// - avec le secret client (saisi dans les paramètres, gardé sur l'appareil) :
//   flux "code d'autorisation" + PKCE, échange direct avec oauth2.googleapis.com
//   (qui accepte le CORS). Le jeton de rafraîchissement renouvelle l'accès en
//   silence, sans limite de durée.

import { parseDate, toDateInput, toRFC3339, localTimeZone, shiftLike, startOfDay } from './dates.js';
import { rruleLine } from './recur.js';

const API = 'https://www.googleapis.com/calendar/v3';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events',
];
// Facultatif : sert aux images (l'appli ne voit que les fichiers qu'elle a créés)
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const TOKEN_KEY = 'agenda.google.token';
const PENDING_KEY = 'agenda.google.pending';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

// Page de retour du flux "code" : à déclarer comme URI de redirection du client
export const redirectUri = () => new URL('oauth.html', location.href).href;

export class AuthError extends Error {
  constructor(msg = 'Connexion Google expirée') {
    super(msg);
    this.name = 'AuthError';
  }
}

let gisPromise = null;
export function loadGis() {
  if (!gisPromise) {
    gisPromise = new Promise((resolve, reject) => {
      if (window.google?.accounts?.oauth2) return resolve();
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        gisPromise = null;
        reject(new Error('Impossible de charger le service de connexion Google (hors ligne ?)'));
      };
      document.head.appendChild(s);
    });
  }
  return gisPromise;
}

export class GoogleAuth {
  constructor(clientId, secret = '') {
    this.clientId = clientId;
    this.secret = secret;
    this.client = null;
    this.pending = null;
    this.refreshing = null;
    this.load();
  }

  load() {
    try {
      const saved = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null');
      if (saved && saved.clientId === this.clientId) {
        Object.assign(this, { token: saved.token, expiresAt: saved.expiresAt, drive: !!saved.drive });
        this.refreshToken = this.secret ? saved.refreshToken || null : null;
      }
    } catch {
      /* rien */
    }
  }

  save() {
    try {
      const data = { clientId: this.clientId, token: this.token, expiresAt: this.expiresAt, drive: this.drive, refreshToken: this.refreshToken || undefined };
      localStorage.setItem(TOKEN_KEY, JSON.stringify(data));
    } catch {
      /* rien */
    }
  }

  // Jeton d'accès utilisable tout de suite
  get valid() {
    return !!this.token && Date.now() < this.expiresAt - 60_000;
  }

  // Connecté : jeton valide, ou renouvelable sans intervention
  get connected() {
    return this.valid || !!this.refreshToken;
  }

  // Jeton valide, renouvelé si besoin. false : il faut se reconnecter.
  // Une erreur réseau remonte telle quelle (hors ligne).
  async ensure() {
    if (this.valid) return true;
    if (!this.refreshToken) return false;
    this.refreshing ??= this.renew().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  async renew() {
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.refreshToken, client_id: this.clientId, client_secret: this.secret }),
    });
    const j = await res.json().catch(() => ({}));
    if (res.status === 400 || res.status === 401) {
      // Jeton révoqué, expiré, ou secret changé
      this.clear();
      return false;
    }
    if (!res.ok) throw new Error(`Erreur Google (${res.status})${j.error_description ? ` : ${j.error_description}` : ''}`);
    this.token = j.access_token;
    this.expiresAt = Date.now() + Number(j.expires_in || 3600) * 1000;
    if (j.refresh_token) this.refreshToken = j.refresh_token;
    if (j.scope) this.drive = j.scope.split(' ').includes(DRIVE_SCOPE);
    this.save();
    return true;
  }

  // Jeton refusé par Google : on le jette, le jeton de rafraîchissement reste
  expire() {
    this.token = null;
    this.expiresAt = 0;
  }

  async init() {
    if (this.secret) return;
    await loadGis();
    if (this.client) return;
    this.client = google.accounts.oauth2.initTokenClient({
      client_id: this.clientId,
      scope: [...SCOPES, DRIVE_SCOPE].join(' '),
      callback: (resp) => {
        const p = this.pending;
        this.pending = null;
        if (!p) return;
        if (resp.error) return p.reject(new Error(resp.error_description || resp.error));
        if (!google.accounts.oauth2.hasGrantedAllScopes(resp, ...SCOPES)) {
          return p.reject(new Error("Il faut cocher l'accès à Google Agenda pour que la synchronisation fonctionne."));
        }
        this.token = resp.access_token;
        this.expiresAt = Date.now() + Number(resp.expires_in || 3600) * 1000;
        this.drive = google.accounts.oauth2.hasGrantedAllScopes(resp, DRIVE_SCOPE);
        this.save();
        p.resolve();
      },
      error_callback: (err) => {
        const p = this.pending;
        this.pending = null;
        if (!p) return;
        const msg =
          err?.type === 'popup_closed' ? 'Connexion annulée.'
          : err?.type === 'popup_failed_to_open' ? 'La fenêtre de connexion Google a été bloquée par le navigateur.'
          : err?.message || 'Échec de la connexion Google.';
        p.reject(new Error(msg));
      },
    });
  }

  // À appeler directement depuis un clic : le navigateur bloque les popups sinon.
  signIn({ consent = false } = {}) {
    if (this.secret) return this.codeSignIn();
    return new Promise((resolve, reject) => {
      if (!this.client) return reject(new Error('Connexion Google pas encore prête, réessaie dans un instant.'));
      this.pending = { resolve, reject };
      this.client.requestAccessToken({ prompt: consent ? 'consent' : '' });
    });
  }

  // Flux "code" : Google renvoie sur oauth.html, qui fait l'échange (finishCodeSignIn)
  // et range les jetons ; cette fenêtre l'apprend par l'événement "storage".
  // Popup bloquée : on part sur Google dans cette fenêtre, retour par oauth.html.
  codeSignIn() {
    const popup = window.open('', 'agenda-google', 'popup,width=500,height=650');
    return new Promise((resolve, reject) => {
      const onStorage = (e) => {
        if (e.key !== TOKEN_KEY) return;
        this.load();
        if (!this.refreshToken) return;
        window.removeEventListener('storage', onStorage);
        resolve();
      };
      window.addEventListener('storage', onStorage);
      codeAuthUrl(this.clientId)
        .then((url) => {
          if (popup) popup.location.href = url;
          else location.assign(url);
        })
        .catch((e) => {
          popup?.close();
          window.removeEventListener('storage', onStorage);
          reject(e);
        });
    });
  }

  // Sur oauth.html : échange du code contre les jetons
  async finishCodeSignIn(params) {
    let pending = null;
    try {
      pending = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null');
      localStorage.removeItem(PENDING_KEY);
    } catch {
      /* rien */
    }
    const err = params.get('error');
    if (err) throw new Error(err === 'access_denied' ? 'Connexion annulée.' : `Google a refusé la connexion (${err}).`);
    if (!pending || pending.state !== params.get('state') || pending.clientId !== this.clientId) {
      throw new Error("Cette connexion ne correspond à aucune demande en cours. Relance-la depuis l'appli.");
    }
    if (!this.secret) throw new Error('Secret client absent des paramètres.');
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: params.get('code'),
        code_verifier: pending.verifier,
        redirect_uri: redirectUri(),
        client_id: this.clientId,
        client_secret: this.secret,
      }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      const why = j.error === 'invalid_client' ? 'secret client incorrect ?' : j.error_description || j.error || res.status;
      throw new Error(`Échec de la connexion Google (${why}).`);
    }
    const granted = (j.scope || '').split(' ');
    if (!SCOPES.every((s) => granted.includes(s))) {
      throw new Error("Il faut cocher l'accès à Google Agenda pour que la synchronisation fonctionne.");
    }
    if (!j.refresh_token) throw new Error("Google n'a pas fourni de jeton de rafraîchissement. Réessaie.");
    this.token = j.access_token;
    this.expiresAt = Date.now() + Number(j.expires_in || 3600) * 1000;
    this.refreshToken = j.refresh_token;
    this.drive = granted.includes(DRIVE_SCOPE);
    this.save();
  }

  clear() {
    this.token = null;
    this.expiresAt = 0;
    this.drive = false;
    this.refreshToken = null;
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* rien */
    }
  }

  signOut() {
    // Révoquer le jeton de rafraîchissement retire tout l'accès accordé
    const token = this.refreshToken || this.token;
    if (token) fetch(REVOKE_URL, { method: 'POST', body: new URLSearchParams({ token }) }).catch(() => {});
    this.clear();
  }
}

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function codeAuthUrl(clientId) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  localStorage.setItem(PENDING_KEY, JSON.stringify({ state, verifier, clientId }));
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: [...SCOPES, DRIVE_SCOPE].join(' '),
    access_type: 'offline',
    // Sans "consent", Google ne redonne pas de jeton de rafraîchissement
    prompt: 'consent',
    include_granted_scopes: 'true',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  });
  return url.href;
}

// Description Google : souvent du HTML léger. On l'affiche en texte brut.
export function htmlToText(html) {
  if (!html || !/[<&]/.test(html)) return html || '';
  const doc = new DOMParser().parseFromString(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n'), 'text/html');
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

function timeBody(allDay, d) {
  return allDay ? { date: toDateInput(d), dateTime: null, timeZone: null } : { date: null, dateTime: toRFC3339(d), timeZone: localTimeZone() };
}

const stripNulls = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));

// Personnes assignées : rangées dans extendedProperties.private, un champ
// invisible pour les invités. Ce ne sont PAS des participants Google : personne
// n'est invité ni notifié, c'est une simple étiquette pour filtrer.
const PEOPLE_KEY = 'agendaPeople';

function readPeople(item) {
  try {
    const v = JSON.parse(item.extendedProperties?.private?.[PEOPLE_KEY] || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch {
    return [];
  }
}

const peopleBody = (people) => ({ private: { [PEOPLE_KEY]: people?.length ? JSON.stringify(people) : null } });

// Pièce jointe Google : fileUrl obligatoire, le reste est déduit du fichier Drive
const attachmentBody = (a) => stripNulls({ fileUrl: a.fileUrl, title: a.title || null, mimeType: a.mimeType || null, iconLink: a.iconLink || null });

const FOLDER_KEY = 'agenda.drive.folder';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

function driveError(e) {
  if (e instanceof AuthError) return e;
  if (e.reason === 'accessNotConfigured' || /has not been used|is disabled/i.test(e.message)) {
    return new Error("L'API Google Drive n'est pas activée dans ton projet Google Cloud (voir le README).");
  }
  if (e.reason === 'insufficientPermissions' || e.reason === 'PERMISSION_DENIED') {
    return Object.assign(new Error("Pas d'accès à Google Drive : reconnecte-toi en cochant l'accès à Drive."), { driveAccess: true });
  }
  return e;
}

export class GoogleStore {
  constructor(auth) {
    this.kind = 'google';
    this.auth = auth;
    this.calendars = new Map();
  }

  // `path` relatif à l'API Calendar, ou adresse complète (Drive).
  // `raw` + `type` : corps envoyé tel quel ; `blob` : réponse lue en binaire.
  async api(path, opts = {}) {
    const { method = 'GET', query, body, raw, type, blob, retried } = opts;
    if (!(await this.auth.ensure())) throw new AuthError();
    const url = new URL(path.startsWith('https:') ? path : API + path);
    for (const [k, v] of Object.entries(query || {})) if (v != null) url.searchParams.set(k, v);
    const contentType = raw ? type : body ? 'application/json' : null;
    const res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${this.auth.token}`, ...(contentType ? { 'Content-Type': contentType } : {}) },
      body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
    if (res.status === 401) {
      // Jeton refusé avant l'heure : un essai de plus avec un jeton neuf
      this.auth.expire();
      if (!retried && this.auth.refreshToken) return this.api(path, { ...opts, retried: true });
      this.auth.clear();
      throw new AuthError();
    }
    if (!res.ok) {
      let msg = `Erreur Google (${res.status})`;
      let reason = '';
      try {
        const j = await res.json();
        if (j.error?.message) msg += ` : ${j.error.message}`;
        reason = j.error?.errors?.[0]?.reason || j.error?.status || '';
      } catch {
        /* rien */
      }
      throw Object.assign(new Error(msg), { status: res.status, reason });
    }
    if (res.status === 204) return null;
    return blob ? res.blob() : res.json();
  }

  async listCalendars() {
    const items = [];
    let pageToken;
    do {
      const r = await this.api('/users/me/calendarList', { query: { pageToken, maxResults: 250 } });
      items.push(...(r.items || []));
      pageToken = r.nextPageToken;
    } while (pageToken);
    const cals = items
      .filter((c) => !c.deleted)
      .map((c) => ({
        id: c.id,
        name: c.summaryOverride || c.summary,
        color: c.backgroundColor || '#039be5',
        primary: !!c.primary,
        editable: c.accessRole === 'owner' || c.accessRole === 'writer',
        selected: c.selected !== false,
      }))
      .sort((a, b) => b.primary - a.primary || b.editable - a.editable || a.name.localeCompare(b.name));
    this.calendars = new Map(cals.map((c) => [c.id, c]));
    return cals;
  }

  fromGoogle(item, cal) {
    const allDay = !!item.start?.date;
    const start = allDay ? parseDate(item.start.date) : new Date(item.start.dateTime);
    const end = allDay ? parseDate(item.end.date) : new Date(item.end?.dateTime || item.start.dateTime);
    const organizerSelf = !item.organizer || item.organizer.self === true || item.organizer.email === cal.id;
    return {
      key: `${cal.id}|${item.id}`,
      id: item.id,
      calendarId: cal.id,
      title: item.summary || (item.visibility === 'private' || !cal.editable ? 'Occupé' : '(Sans titre)'),
      start,
      end,
      allDay,
      location: item.location || '',
      description: htmlToText(item.description),
      rawDescription: item.description || '',
      colorId: item.colorId || null,
      people: readPeople(item),
      attachments: (item.attachments || []).map(({ fileId, fileUrl, title, mimeType, iconLink }) => ({ fileId, fileUrl, title, mimeType, iconLink })),
      recurringEventId: item.recurringEventId || null,
      htmlLink: item.htmlLink,
      editable: cal.editable && !item.locked && (organizerSelf || !!item.guestsCanModify),
    };
  }

  async listEvents(rangeStart, rangeEnd, calendarIds) {
    const results = await Promise.allSettled(
      calendarIds.map(async (calId) => {
        const cal = this.calendars.get(calId);
        if (!cal) return [];
        const out = [];
        let pageToken;
        do {
          const r = await this.api(`/calendars/${encodeURIComponent(calId)}/events`, {
            query: {
              timeMin: rangeStart.toISOString(),
              timeMax: rangeEnd.toISOString(),
              singleEvents: 'true',
              maxResults: 2500,
              pageToken,
            },
          });
          for (const it of r.items || []) if (it.status !== 'cancelled' && it.start) out.push(this.fromGoogle(it, cal));
          pageToken = r.nextPageToken;
        } while (pageToken);
        return out;
      }),
    );
    const auth = results.find((r) => r.status === 'rejected' && r.reason instanceof AuthError);
    if (auth) throw auth.reason;
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length === results.length && failed.length) throw failed[0].reason;
    const events = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    events.partialError = failed.length ? failed[0].reason : null;
    return events;
  }

  eventPath(calId, id) {
    return `/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(id)}`;
  }

  async getSeries(ev) {
    const m = await this.api(this.eventPath(ev.calendarId, ev.recurringEventId));
    return { rrule: rruleLine(m.recurrence), start: m.start?.date ? parseDate(m.start.date) : new Date(m.start.dateTime) };
  }

  async createEvent(data) {
    const body = stripNulls({
      summary: data.title,
      location: data.location || null,
      description: data.description || null,
      colorId: data.colorId || null,
      start: stripNulls(timeBody(data.allDay, data.start)),
      end: stripNulls(timeBody(data.allDay, data.end)),
      recurrence: data.rrule ? [data.rrule] : null,
      extendedProperties: data.people?.length ? peopleBody(data.people) : null,
      attachments: data.attachments?.length ? data.attachments.map(attachmentBody) : null,
    });
    await this.api(`/calendars/${encodeURIComponent(data.calendarId)}/events`, { method: 'POST', body, query: { supportsAttachments: 'true' } });
  }

  async updateEvent(ev, full, changes, scope) {
    const series = ev.recurringEventId && scope === 'series';
    const id = series ? ev.recurringEventId : ev.id;
    const path = this.eventPath(ev.calendarId, id);
    const body = {};
    if ('title' in changes) body.summary = changes.title;
    if ('location' in changes) body.location = changes.location;
    if ('description' in changes) body.description = changes.description;
    if ('colorId' in changes) body.colorId = changes.colorId;
    if ('people' in changes) body.extendedProperties = peopleBody(changes.people);
    if ('attachments' in changes) body.attachments = changes.attachments.map(attachmentBody);

    let master = null;
    if (series && ('start' in changes || 'rrule' in changes)) master = await this.api(path);

    if ('start' in changes) {
      let start = full.start;
      let end = full.end;
      if (series) {
        // On décale le début de la série comme on a décalé cette occurrence
        const mStart = master.start.date ? parseDate(master.start.date) : new Date(master.start.dateTime);
        const mEnd = master.end.date ? parseDate(master.end.date) : new Date(master.end.dateTime);
        start = shiftLike(mStart, ev.start, full.start);
        end = shiftLike(mEnd, ev.end, full.end);
        if (full.allDay) {
          start = startOfDay(start);
          end = startOfDay(end);
        }
      }
      body.start = timeBody(full.allDay, start);
      body.end = timeBody(full.allDay, end);
    }

    if ('rrule' in changes) {
      const others = (master?.recurrence || []).filter((l) => !/^RRULE:/i.test(l));
      body.recurrence = changes.rrule ? [changes.rrule, ...others] : [];
    }

    if (Object.keys(body).length) await this.api(path, { method: 'PATCH', body, query: { supportsAttachments: 'true' } });
    if ('calendarId' in changes) {
      await this.api(`${path}/move`, { method: 'POST', query: { destination: changes.calendarId } });
    }
  }

  async deleteEvent(ev, scope) {
    const id = ev.recurringEventId && scope === 'series' ? ev.recurringEventId : ev.id;
    await this.api(this.eventPath(ev.calendarId, id), { method: 'DELETE' });
  }

  // --- Images (Google Drive, dossier « Agenda ») ---

  async driveFolder() {
    let id = localStorage.getItem(FOLDER_KEY);
    if (id) return id;
    const q = `name = 'Agenda' and mimeType = '${FOLDER_MIME}' and trashed = false`;
    const r = await this.api(`${DRIVE}/files`, { query: { q, spaces: 'drive', fields: 'files(id)', pageSize: 1 } });
    id = r.files?.[0]?.id;
    if (!id) id = (await this.api(`${DRIVE}/files`, { method: 'POST', query: { fields: 'id' }, body: { name: 'Agenda', mimeType: FOLDER_MIME } })).id;
    try {
      localStorage.setItem(FOLDER_KEY, id);
    } catch {
      /* rien */
    }
    return id;
  }

  async uploadImage(file) {
    try {
      let folder = await this.driveFolder();
      const send = () => {
        const b = `agenda${Math.random().toString(36).slice(2)}`;
        const meta = { name: file.name || 'Image', mimeType: file.type, parents: [folder] };
        const raw = new Blob([
          `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
          `--${b}\r\nContent-Type: ${file.type || 'application/octet-stream'}\r\n\r\n`,
          file,
          `\r\n--${b}--`,
        ]);
        return this.api(DRIVE_UPLOAD, {
          method: 'POST',
          query: { uploadType: 'multipart', fields: 'id,name,mimeType,webViewLink,iconLink' },
          raw,
          type: `multipart/related; boundary=${b}`,
        });
      };
      let f;
      try {
        f = await send();
      } catch (e) {
        // Dossier supprimé entre-temps : on en recrée un
        if (e.status !== 404) throw e;
        localStorage.removeItem(FOLDER_KEY);
        folder = await this.driveFolder();
        f = await send();
      }
      return { fileId: f.id, fileUrl: f.webViewLink, title: f.name, mimeType: f.mimeType, iconLink: f.iconLink };
    } catch (e) {
      throw driveError(e);
    }
  }

  async fetchImage(att) {
    if (!att.fileId) throw new Error('Image sans fichier Drive');
    try {
      return await this.api(`${DRIVE}/files/${encodeURIComponent(att.fileId)}`, { query: { alt: 'media' }, blob: true });
    } catch (e) {
      throw driveError(e);
    }
  }
}
