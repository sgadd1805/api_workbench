// Lays out the commit graph (views/gitpage.js draws it).
// layoutGraph(commits) takes [{ hash, parents }], children before parents, and gives each commit a row:
//   { lane, color, lines: [{ from, to, half: 'top' | 'bottom' | 'full', color }] }
// A row's lines run from its top edge to the dot ('top'), from the dot to its bottom edge ('bottom'), or past it
// ('full'); from / to are lanes. Colours are numbers the view maps to its palette.
export function layoutGraph(commits) {
  const lanes = []; // lane → { hash it leads to, color } | null
  let nextColor = 0, width = 1;
  const free = () => { const i = lanes.indexOf(null); return i === -1 ? lanes.length : i; };
  const rows = commits.map(({ hash, parents }) => {
    const waiting = lanes.flatMap((l, i) => (l?.hash === hash ? [i] : []));
    const lane = waiting.length ? waiting[0] : free();
    const color = waiting.length ? lanes[lane].color : nextColor++;
    const lines = lanes.flatMap((l, i) => (!l ? [] : l.hash === hash ? [{ from: i, to: lane, half: 'top', color: l.color }] : [{ from: i, to: i, half: 'full', color: l.color }]));
    for (const i of waiting) lanes[i] = null;
    parents.forEach((parent, k) => {
      // The first parent carries on straight down, so a branch keeps its lane and joins at the commit itself.
      let to = k === 0 ? lane : lanes.findIndex((l) => l?.hash === parent);
      if (to === -1) to = free();
      if (k === 0 || !lanes[to]) lanes[to] = { hash: parent, color: k === 0 ? color : nextColor++ };
      lines.push({ from: lane, to, half: 'bottom', color: lanes[to].color });
    });
    width = Math.max(width, lane + 1, lanes.length);
    while (lanes.length && !lanes.at(-1)) lanes.pop();
    return { lane, color, lines };
  });
  return { rows, width };
}
