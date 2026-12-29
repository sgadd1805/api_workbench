// The app's one icon set: small stroke icons drawn in currentColor, so they follow the text colour
// and theme. icon(name, { label }) → inline SVG markup; with a label it's announced to screen readers,
// otherwise it's decorative (aria-hidden) and the surrounding button should carry a title / label.
const P = {
  folder: '<path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z"/>',
  file: '<path d="M4 2h5l3 3v9H4z"/><path d="M9 2v3h3"/>',
  files: '<path d="M5.5 1.5h4.5l3 3v7H5.5z"/><path d="M10 1.5v3h3M5.5 4.5H3v10h7.5v-3"/>',
  globe: '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c1.8 1.7 2.7 3.7 2.7 6S9.8 12.3 8 14C6.2 12.3 5.3 10.3 5.3 8S6.2 3.7 8 2z"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3.5 3.5"/>',
  bell: '<path d="M4 11V7a4 4 0 0 1 8 0v4l1.5 1.5h-11z"/><path d="M6.5 14a1.5 1.5 0 0 0 3 0"/>',
  chat: '<path d="M2.5 3h11v8H7.5L4.5 13.6V11h-2z"/>',
  lock: '<rect x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
  send: '<path d="M8 13V3M4 7l4-4 4 4"/>',
  gear: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>',
  trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.7 9h5.6l.7-9"/>',
  edit: '<path d="M10.5 2.5l3 3L6 13H3v-3z"/>',
  more: '<circle cx="3.5" cy="8" r="1" fill="currentColor"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="12.5" cy="8" r="1" fill="currentColor"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  play: '<path d="M5 3.5v9l7-4.5z" fill="currentColor"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor"/>',
  pause: '<path d="M5.5 3.5v9M10.5 3.5v9"/>',
  back: '<path d="M13 8H3M7 4 3 8l4 4"/>',
  'chevron-right': '<path d="m6 3.5 4.5 4.5L6 12.5"/>',
  'chevron-up': '<path d="m3.5 10 4.5-4.5L12.5 10"/>',
  layers: '<path d="M8 2 2 5.2l6 3.2 6-3.2zM2.5 8.3 8 11.2l5.5-2.9M2.5 11.1 8 14l5.5-2.9"/>',
  branches: '<circle cx="4" cy="12.5" r="1.7"/><circle cx="12" cy="3.5" r="1.7"/><path d="M4 10.8V5.5a2 2 0 0 1 2-2h2.5M7 1.8l1.7 1.7L7 5.2M12 5.2v5.3a2 2 0 0 1-2 2H7.5M9 10.8l-1.7 1.7L9 14.2"/>',
  'chevron-down': '<path d="m3.5 6 4.5 4.5L12.5 6"/>',
  check: '<path d="m3 8.5 3 3 7-7"/>',
  requests: '<path d="M2.5 5.5h11M10.5 2.5l3 3-3 3M13.5 11h-11M5.5 8l-3 3 3 3"/>',
  git: '<circle cx="4.5" cy="3.5" r="1.7"/><circle cx="4.5" cy="12.5" r="1.7"/><circle cx="11.5" cy="5.5" r="1.7"/><path d="M4.5 5.2v5.6M11.5 7.2c0 2.6-3.5 2.6-6.4 3.8"/>',
  database: '<ellipse cx="8" cy="3.8" rx="5" ry="2"/><path d="M3 3.8v8.4c0 1.1 2.2 2 5 2s5-.9 5-2V3.8M3 8c0 1.1 2.2 2 5 2s5-.9 5-2"/>',
  timeline: '<path d="M4 2v12M7 4h6.5M7 8h4.5M7 12h6.5"/><circle cx="4" cy="4" r="1.3" fill="currentColor"/><circle cx="4" cy="8" r="1.3" fill="currentColor"/><circle cx="4" cy="12" r="1.3" fill="currentColor"/>',
  fakes: '<rect x="2" y="2.5" width="12" height="4.5" rx="1"/><rect x="2" y="9" width="12" height="4.5" rx="1" stroke-dasharray="2 1.6"/><path d="M4.5 4.75v.01M4.5 11.25v.01"/>',
  run: '<path d="M4.5 3v10l8-5z"/>',
  pipeline: '<circle cx="3" cy="8" r="1.6"/><circle cx="8" cy="8" r="1.6"/><circle cx="13" cy="8" r="1.6"/><path d="M4.6 8h1.8M9.6 8h1.8"/>',
  code: '<path d="M5.5 4 2 8l3.5 4M10.5 4 14 8l-3.5 4"/>',
  work: '<rect x="2" y="5" width="12" height="8.5" rx="1"/><path d="M5.5 5V2.8h5V5M2 9h12"/>',
  pin: '<path d="M6 2h4l-.6 5 2.1 2.5h-7L6.6 7zM8 9.5V14"/>',
  commands: '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.2"/><path d="m4.5 6 2 2-2 2M8.5 10.2h3"/>',
  book: '<path d="M8 4C6.5 2.8 4.3 2.5 2 2.8v9.7c2.3-.3 4.5 0 6 1.2 1.5-1.2 3.7-1.5 6-1.2V2.8C11.7 2.5 9.5 2.8 8 4zM8 4v9.7"/>',
  todos: '<path d="m2 4 1.2 1.2L5.5 2.8M2 10.8 3.2 12l2.3-2.4M8 4h6M8 11h6"/>',
  tools: '<path d="M13.5 4.5 11 7 9 5l2.5-2.5a3.5 3.5 0 0 0-4.6 4.6L2.5 11.5l2 2 4.4-4.4a3.5 3.5 0 0 0 4.6-4.6z"/>',
  key: '<circle cx="5" cy="11" r="2.7"/><path d="m7 9 6-6M11 5l2 2"/>',
  history: '<path d="M2.5 8a5.5 5.5 0 1 0 1.8-4.1L2.5 5.5M2.5 2.5v3h3M8 5v3.2l2 1.3"/>',
  gauge: '<path d="M2.5 11.5a5.8 5.8 0 1 1 11 0M8 10l3-3.5"/>',
  rally: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="m4.3 6 1 1 1.6-1.8M8.8 6h3M4.3 10.4l1 1 1.6-1.8M8.8 10.4h3"/>',
  cloudlogs: '<g transform="translate(0 -3)"><path d="M4.6 12.5a3 3 0 0 1-.3-6 4 4 0 0 1 7.7 1 2.5 2.5 0 0 1-.4 5z"/></g><path d="M4 12h8M4 14.5h5"/>',
  cloud: '<path d="M4.6 12.5a3 3 0 0 1-.3-6 4 4 0 0 1 7.7 1 2.5 2.5 0 0 1-.4 5z"/>',
  gitlab: '<path d="M8 14 1.8 9.2 3.8 2.5l1.7 4.2h5l1.7-4.2 2 6.7z"/>',
  pulse: '<path d="M1.5 8.5h3l2-5 3 9 2-4h3"/>',
  mic: '<rect x="6" y="1.5" width="4" height="8" rx="2"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5"/>',
  audio: '<path d="M2.5 6.5v3M5.2 4v8M8 2.5v11M10.8 5v6M13.5 6.5v3"/>',
  compare: '<path d="M2.5 3h4.5v10H2.5zM9 3h4.5v10H9z"/>',
  split: '<rect x="2" y="3" width="12" height="10" rx="1"/><path d="M8 3v10"/>',
  'side-left': '<rect x="2" y="3" width="12" height="10" rx="1"/><path d="M6 3v10"/>',
  'side-right': '<rect x="2" y="3" width="12" height="10" rx="1"/><path d="M10 3v10"/>',
  'side-bottom': '<rect x="2" y="3" width="12" height="10" rx="1"/><path d="M2 9.5h12"/>',
  warning: '<path d="M8 2 1.5 13.5h13z"/><path d="M8 6.5v3.5M8 12v.01"/>',
};

export function icon(name, { label = '', size = 14 } = {}) {
  const body = P[name];
  if (!body) return '';
  const a11y = label ? `role="img" aria-label="${label.replace(/"/g, '&quot;')}"` : 'aria-hidden="true"';
  return `<svg class="icon icon-${name}" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${a11y} focusable="false">${body}</svg>`;
}

export const ICON_NAMES = Object.keys(P);
