// The Swagger viewer's documents: the project's API specs, and others opened only to read (DB.settings.apiDocs, the same
// shape as a project's specs; the documents themselves are stored by main/specs.js like any spec's).
import { DB, S, currentProject } from './store.js';
import { typeLabel } from './openapi/docs.js';

export const docList = () => ({ project: currentProject()?.specs || [], opened: DB.settings.apiDocs || [] });
// The one on screen: the one chosen last, while this project has it.
export function currentDoc() { const { project, opened } = docList(), all = [...project, ...opened]; return all.find((s) => s.id === S.swagger.id) || all[0] || null; }

export const schemasOf = (doc) => (doc.swagger ? doc.definitions : doc.components?.schemas) || {};
export const schemaKey = (name) => `schema ${name}`;

// Operations by tag: tags in the document's own order first, then as they come; the untagged ones last.
export function byTag(analysis, query = '') {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean), groups = new Map((analysis.doc.tags || []).map((t) => [t?.name, []]));
  for (const op of analysis.operations) {
    const text = [op.key, op.summary, op.operationId, ...op.tags].join(' ').toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    for (const tag of op.tags.length ? new Set(op.tags) : ['']) { if (!groups.has(tag)) groups.set(tag, []); groups.get(tag).push(op); }
  }
  const about = new Map((analysis.doc.tags || []).map((t) => [t?.name, t?.description]));
  return [...groups].filter(([, ops]) => ops.length).sort(([a], [b]) => !a - !b).map(([tag, ops]) => ({ tag, name: tag || (groups.size > 1 ? 'Other' : 'Operations'), description: about.get(tag) || '', ops }));
}
export function schemasLike(analysis, query = '') {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return Object.entries(schemasOf(analysis.doc)).filter(([name]) => words.every((w) => name.toLowerCase().includes(w))).map(([name, schema]) => ({ name, schema, type: typeLabel(schema, analysis.doc) }));
}

// How an operation is signed in to: one entry per alternative, each a list of what it needs. [] = nothing.
export function signIn(analysis, op) {
  const needs = op ? op.security ?? analysis.security : analysis.security;
  return (needs || []).map((alt) => Object.entries(alt).map(([name, scopes]) => ({ name, scopes: scopes || [], how: describeScheme(analysis.securitySchemes[name]) })));
}
export function describeScheme(s) {
  if (!s) return '';
  if (s.type === 'apiKey') return `API key in the ${s.in} "${s.name}"`;
  if (s.type === 'basic' || (s.type === 'http' && /^basic$/i.test(s.scheme))) return 'User name and password (Basic)';
  if (s.type === 'http') return /^bearer$/i.test(s.scheme) ? `Bearer token${s.bearerFormat ? ` (${s.bearerFormat})` : ''}` : s.scheme || 'HTTP';
  if (s.type === 'oauth2') return `OAuth 2 (${s.flow || Object.keys(s.flows || {}).join(', ') || 'any flow'})`;
  if (s.type === 'openIdConnect') return 'OpenID Connect';
  return s.type || '';
}

// Servers as full addresses where possible: a relative one belongs to where the document came from.
export function serversOf(analysis, source) {
  return analysis.serverUrls.map((u) => { try { return source?.type === 'url' ? new URL(u, source.location).href.replace(/\/$/, '') : u; } catch { return u; } });
}
