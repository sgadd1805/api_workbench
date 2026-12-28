// The settings.xml Maven runs with (main/maven.js): the app's own choice, DB.settings.mavenSettings, for tasks that name none and for
// Project Commands. With or without a project.
import { DB, saveDB } from '../store.js';
import { notify } from '../../shared/notify.js';
import { renderPage } from '../views/index.js';

export const pickMavenSettings = () => window.electronAPI.pickFile({ title: 'Maven settings.xml', from: '~/.m2', filters: [{ name: 'Maven settings', extensions: ['xml'] }, { name: 'All files', extensions: ['*'] }] });

function use(path) {
  DB.settings.mavenSettings = path; saveDB(); renderPage('settings');
  notify(path ? `Maven runs with ${path}` : 'Maven runs with its own settings.xml');
}
export const mavenActions = {
  async 'maven-browse'() { const path = await pickMavenSettings(); if (path) use(path); },
  'maven-clear'() { use(''); },
};
export function onMavenSetting(el) {
  if (el.id !== 'set-maven') return false;
  DB.settings.mavenSettings = el.value.trim(); saveDB(); return true;
}
