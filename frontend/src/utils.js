export const ALL_WEEKS = (1 << 14) - 2; // bits 1..13

// Turns a remark like "Teaching Wk2-6,8-12" into a bitmask of teaching weeks (bit n = week n).
// Lessons with no week info are assumed to run every week.
export const parseWeeks = (remark) => {
  if (!remark) return ALL_WEEKS;
  if (/not conducted during teaching weeks/i.test(remark)) return 0;
  const match = remark.match(/Wk\s*([\d,\-\s]+)/i);
  if (!match) return ALL_WEEKS;
  let mask = 0;
  for (const part of match[1].split(',')) {
    const [from, to] = part.split('-').map(n => parseInt(n, 10));
    if (isNaN(from)) continue;
    for (let w = from; w <= (isNaN(to) ? from : to); w++) {
      if (w >= 1 && w <= 13) mask |= (1 << w);
    }
  }
  return mask || ALL_WEEKS;
};

export const getClashingCourses = (lessons1, lessons2) => {
  if (!lessons1 || !lessons2) return null;
  const clashes = new Set();
  for (const l1 of lessons1) {
    for (const l2 of lessons2) {
      if (l1.day === l2.day && l1.time && l2.time) {
        const start1 = parseInt(l1.time.split('-')[0]);
        const end1 = parseInt(l1.time.split('-')[1]);
        const start2 = parseInt(l2.time.split('-')[0]);
        const end2 = parseInt(l2.time.split('-')[1]);
        if (start1 < end2 && end1 > start2 && (parseWeeks(l1.remark) & parseWeeks(l2.remark)) !== 0) {
          clashes.add(l2.courseCode);
        }
      }
    }
  }
  return clashes.size > 0 ? Array.from(clashes).join(', ') : null;
};
