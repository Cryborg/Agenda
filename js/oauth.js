// Retour du flux "code d'autorisation" (connexion Google avec secret client).
// Échange le code contre les jetons, les range, puis se ferme (popup) ou
// revient à l'agenda (connexion dans la même fenêtre).

import { GoogleAuth } from './store-google.js';

const SETTINGS_KEY = 'agenda.settings';
const msg = document.getElementById('msg');
const back = document.getElementById('back');
const params = new URLSearchParams(location.search);
history.replaceState(null, '', location.pathname);

try {
  const settings = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
  await new GoogleAuth(settings.clientId || '', settings.clientSecret || '').finishCodeSignIn(params);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...settings, mode: 'google', everConnected: true }));
  msg.textContent = 'Connecté à Google Agenda. Tu peux fermer cette fenêtre.';
  window.close();
  // Fenêtre que le navigateur refuse de fermer : on revient à l'agenda
  setTimeout(() => location.replace('./'), 800);
} catch (e) {
  msg.textContent = e.message || String(e);
  msg.classList.add('bad');
  back.hidden = false;
}
