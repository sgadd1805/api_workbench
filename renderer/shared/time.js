// A length or a place in a recording: 0:05, 12:40, 1:02:03
export const clock = (seconds) => { const s = Math.max(0, Math.floor(seconds)), h = Math.floor(s / 3600); return `${h ? `${h}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}` : Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
