// Speech to text on the Audio page (actions/transcripts.js): which Whisper to use, and a recording's transcript next to its player.
import { $, esc } from '../../shared/html.js';
import { icon } from '../../shared/icons.js';
import { scrollButtons } from '../autoscroll.js';
import { DB, S } from '../store.js';

export const whisperSet = () => ({ kind: 'cpp', program: '', model: '', url: '', language: '', ...DB.settings.audio.whisper });
export const whisperReady = (w = whisperSet()) => (w.kind === 'server' ? !!w.url.trim() : w.kind === 'python' || !!w.model.trim());
const KINDS = { cpp: 'whisper.cpp (whisper-cli)', python: 'Python command (whisper)', server: 'A server on this computer' };

// What "Find my Whisper" found: the one it uses, others that are there, or what is missing with the commands to get it.
function foundHtml(memory) {
  const { finding, found: f } = S.transcripts, data = memory ? 'data-memory="1"' : '';
  const button = `<button class="${whisperReady() ? 'btn-ghost small' : 'btn-primary'}" data-action="whisper-find" ${data} ${finding || S.transcripts.testing ? 'disabled' : ''}>${f?.steps.length ? 'Look again' : 'Find my Whisper'}</button>`;
  const row = (text) => `<div class="whisper-find">${button}<span role="status" class="${finding || !f ? 'hint' : f.using ? 'assert-pass' : 'warn-text'}">${esc(text)}</span></div>`;
  if (finding) return row(finding.step);
  if (!f) return row('Looks for one on this computer, fills in the settings below and tests them. It downloads nothing.');
  const others = f.others.length ? `<ul class="whisper-others">${f.others.map((o, i) => `<li><span class="grow">${esc(o.name)}${o.error ? `<br><span class="hint">${esc(o.error)}</span>` : ''}</span><button class="btn-ghost small" data-action="whisper-use" data-i="${i}" ${data}>Use this one</button></li>`).join('')}</ul>` : '';
  if (f.using) return `${row(`Found ${f.using}. It works, and is filled in below.`)}${others && `<p class="hint">Also on this computer:</p>${others}`}`;
  if (!f.steps.length) return `${row('Found Whisper, but its test failed.')}${others}`;
  return `${row(f.partly ? 'Whisper is on this computer, but something it needs is missing.' : 'No Whisper was found on this computer.')}
    <p>${f.steps.length > 1 ? 'Run these' : 'Run this'} in ${f.platform === 'win32' ? 'PowerShell' : 'a terminal'}${f.steps.length > 1 ? ', one after the other' : ''}, then press <b>Look again</b>. The app doesn't download anything itself.</p>
    <ol class="whisper-steps">${f.steps.map((s) => `<li>${esc(s.text)} ${s.link ? `<a href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.link)}</a>` : `<div><code>${esc(s.command)}</code><button class="btn-ghost small" data-action="copy-text" data-text="${esc(s.command)}">Copy</button></div>`}</li>`).join('')}</ol>
    <p class="hint">Is it installed somewhere else? Choose it below.</p>`;
}

// memory: for speaking to Claude (actions/voice.js), which gives Whisper the sound without a file: the test does so too
export function whisperHtml({ memory = false } = {}) {
  const w = whisperSet(), t = S.transcripts;
  const field = (key, label, placeholder, pick, hint) => `<div class="spec-row"><label class="hint net-label" for="whisper-${key}">${label}</label><input type="text" id="whisper-${key}" class="grow" value="${esc(w[key])}" placeholder="${esc(placeholder)}" spellcheck="false"/>
    ${pick ? `<button class="btn-ghost small" data-action="whisper-pick" data-key="${key}">Choose…</button>` : ''}</div>${hint ? `<div class="spec-row"><span class="net-label"></span><span class="hint">${hint}</span></div>` : ''}`;
  const fields = {
    cpp: () => field('program', 'Program', 'whisper-cli, when it is in the path', true) + field('model', 'Model file', 'ggml-….bin', true),
    python: () => field('program', 'Program', 'whisper, when it is in the path', true, 'The <code>whisper</code> command, one that takes the same options (<code>whisper-ctranslate2</code>), or a <code>python</code> that has it installed.')
      + field('model', 'Model', 'Its own choice', false, 'A name such as <code>small</code>, or a file. Whisper itself downloads a named model the first time; the recording is not sent.'),
    server: () => field('url', 'Address', 'http://127.0.0.1:8080', false, 'whisper.cpp\'s <code>whisper-server</code>, or the full address of one that works like OpenAI\'s, ending in <code>/v1/audio/transcriptions</code>. Only this computer\'s own address is accepted.') + field('model', 'Model', 'Only if the server asks for one', false),
  };
  return `<details id="whisper-setup" ${t.setup ? 'open' : ''}><summary>Speech to text with your own Whisper${whisperReady(w) ? ` <span class="hint">${esc(KINDS[w.kind])}</span>` : ' <span class="hint">not set up</span>'}</summary>
    ${foundHtml(memory)}
    <div class="runner-form audio-controls">
      <div class="spec-row"><label class="hint net-label" for="whisper-kind">Whisper</label><select id="whisper-kind">${Object.entries(KINDS).map(([k, l]) => `<option value="${k}" ${k === w.kind ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${fields[w.kind]()}
      ${field('language', 'Language', 'Found by Whisper', false, 'A code such as <code>en</code>. Naming it gives better text when there are long silences.')}
      <div class="spec-row"><span class="net-label"></span><button class="btn-ghost small" data-action="whisper-test" ${memory ? 'data-memory="1" ' : ''}${t.testing || t.finding ? 'disabled' : ''}>${t.testing ? 'Testing…' : 'Test'}</button>
        <span id="whisper-result" role="status" class="${t.tested ? (t.tested.ok ? 'assert-pass' : 'warn-text') : 'hint'}">${esc(t.tested?.text || 'Loads the model and lets it listen to two seconds of a tone.')}</span></div>
    </div></details>`;
}

// transcript.md's lines: "**Me** (0:05) What was said"
export function linesOf(text) {
  return text.split('\n').flatMap((line) => {
    const m = /^(?:\*\*(.+?)\*\* )?\((\d+(?::\d\d){1,2})\) (.*)$/.exec(line.trim()); if (!m) return [];
    return [{ who: m[1] || '', at: m[2], seconds: m[2].split(':').reduce((n, x) => n * 60 + +x, 0), text: m[3].replace(/\\([\\`*_[\]<>|~$])/g, '$1') }];
  });
}
export function transcriptHtml(x) {
  const t = S.transcripts, job = t.job?.id === x.id ? t.job : null;
  if (job) return `<div class="transcript-bar"><progress id="transcript-progress" max="1" value="${job.done}" aria-label="Transcribing"></progress><span class="hint" id="transcript-step">${esc(job.step)}</span><button class="btn-ghost small" data-action="transcript-stop">Stop</button></div>`;
  if (!x.transcript) return `<div class="transcript-bar"><button class="btn-ghost small" data-action="transcript-make" data-id="${esc(x.id)}" ${t.job ? 'disabled title="Another recording is being transcribed"' : ''}>Transcribe</button><span class="hint">Writes down what was said, with your own Whisper on this computer.</span></div>`;
  if (t.open?.id !== x.id) return '<p class="hint">Reading the transcript…</p>';
  const lines = t.open.lines;
  return `<div class="transcript-bar"><b>Transcript</b>${scrollButtons('transcript')}<span class="grow"></span><button class="btn-ghost small" data-action="mt-from-audio" data-id="${esc(x.id)}" title="Claude writes them, once you press its button on the next page">Summary and to-dos…</button><button class="btn-ghost small" data-action="transcript-edit">Open in the editor</button></div>
    <div id="transcript" class="transcript" tabindex="0">${lines.map((l) => `<div class="transcript-line${l.who === 'Me' ? ' me' : ''}"><button class="link-btn" data-action="transcript-go" data-at="${l.seconds}" title="Listen from here">${l.at}</button><b>${esc(l.who)}</b><span>${esc(l.text)}</span></div>`).join('') || '<p class="hint">Nothing was said that Whisper could make out.</p>'}</div>`;
}
// The line being heard
export function markLine(seconds) {
  const el = $('transcript'); if (!el) return;
  let now = null; const all = el.querySelectorAll('.transcript-line');
  for (const l of all) if (+l.firstElementChild.dataset.at <= seconds) now = l;
  for (const l of all) l.classList.toggle('now', l === now);
}
