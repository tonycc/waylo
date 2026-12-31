/** 原型里使用的线条图标 */
const PATHS = {
  folder: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2.500h9A1.5 1.5 0 0 1 21 9v8.500a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 17.500z',
  right: 'M9 5l7 7-7 7',
  left: 'M15 5l-7 7 7 7',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  check: 'M5 12.500l4.500 4.500L19 7.500',
  x: 'M6 6l12 12M18 6L6 18',
  pick: 'M5 4l5.500 15 2.300-6.200L19 10.500zM13 13l6 6',
  send: 'M12 19V5M6 11l6-6 6 6',
  desk: 'M3 5h18v11H3zM9 20h6M12 16v4',
  phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2',
  hist: 'M4 12a8 8 0 1 0 2.500-5.800L4 8.500M4 4v4.500h4.500M12 8v4.500l3 2',
  reload: 'M20 12a8 8 0 1 1-2.500-5.800L20 8.500M20 4v4.500h-4.500',
  ring: 'M12 4.500a7.500 7.500 0 1 0 .1 0',
  okc: 'M12 4.500a7.500 7.500 0 1 0 .1 0M8.700 12.300l2.300 2.300 4.400-4.900',
  clock: 'M12 4.500a7.500 7.500 0 1 0 .1 0M12 8.200v4.200l2.700 1.600',
  updown: 'M8.500 9.500L12 6l3.500 3.500M8.500 14.500L12 18l3.500-3.500',
  warn: 'M12 4.500l8.300 14.500H3.700zM12 10v4M12 16.500v.1',
  shield: 'M12 3.800l6.800 2.400v5.300c0 4.200-2.800 7.200-6.800 8.700-4-1.500-6.800-4.500-6.800-8.700V6.200z',
  panelL: 'M5.500 5h13A1.500 1.500 0 0 1 20 6.500v11a1.500 1.500 0 0 1-1.500 1.500h-13A1.500 1.500 0 0 1 4 17.500v-11A1.500 1.500 0 0 1 5.500 5zM9.500 5v14',
  panelR: 'M5.500 5h13A1.500 1.500 0 0 1 20 6.500v11a1.500 1.500 0 0 1-1.500 1.500h-13A1.500 1.500 0 0 1 4 17.500v-11A1.500 1.500 0 0 1 5.500 5zM14 5v14',
  compose: 'M12.500 5H7a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5.500M10 14l.500-2.500L17.700 4.300a1.400 1.400 0 0 1 2 2L12.500 13.500z',
  brush: 'M14.500 5.500l4 4L9 19H5v-4zM12 8l4 4',
  spark: 'M12 4l1.900 5.100L19 11l-5.100 1.900L12 18l-1.900-5.100L5 11l5.100-1.900zM18.500 16v4M16.500 18h4',
  undo: 'M8 5L4 9l4 4M4 9h10a5.500 5.500 0 0 1 0 11h-4',
  code: 'M8.500 7L3.500 12l5 5M15.500 7l5 5-5 5',
};
export type IconName = keyof typeof PATHS | 'stop';
export function Icon({ name }: { name: IconName }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">{name === 'stop' ? <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" /> : <path d={PATHS[name]} />}</svg>;
}
const MARKS = {
  Claude: 'M12 4.5v15M4.5 12h15M6.7 6.7l10.600 10.600M17.300 6.700L6.700 17.300',
  Codex: 'M5.500 7l5 5-5 5M13 17h6',
  Waylo: 'M4.500 7.500l4 9.500 3.700-7.500 3.300 7.500 4-9.500',
};
export type MarkName = keyof typeof MARKS;
export function Mark({ name }: { name: MarkName }) {
  return <span className={`ag ${name}`} aria-hidden="true"><svg viewBox="0 0 24 24"><path d={MARKS[name]} stroke="currentColor" /></svg></span>;
}
