import { parseWeeks } from './utils.js';

// Teaching weeks 1..13 by 7 days; index = week * 7 + day (week 0 unused).
const WEEK_DAY_SLOTS = 14 * 7;

export const generateTimetables = (courseData, selectedCourseCodes, config) => {
  if (!selectedCourseCodes || selectedCourseCodes.length === 0) return { success: false, reason: "No courses selected." };

  const parseTime = (timeStr) => {
    if (!timeStr) return 0;
    const hrs = parseInt(timeStr.substring(0, 2), 10);
    const mins = parseInt(timeStr.substring(2, 4), 10);
    return hrs + (mins / 60);
  };

  const parseToBitmask = (timeStr) => {
    if (!timeStr) return 0;
    const [start, end] = timeStr.split('-');
    // Minutes since 08:00. Round the start down and the end up so every slot a
    // lesson touches is marked (e.g. 1030-1150 covers 10:30, 11:00 and 11:30).
    const getMinutes = (t) => parseInt(t.substring(0, 2), 10) * 60 + parseInt(t.substring(2, 4), 10) - 8 * 60;
    const startSlot = Math.floor(getMinutes(start) / 30);
    const endSlot = Math.ceil(getMinutes(end) / 30);
    let mask = 0;
    for (let i = startSlot; i < endSlot; i++) {
      if (i >= 0 && i < 32) mask |= (1 << i);
    }
    return mask;
  };

  const dayMap = { 'MON': 0, 'TUE': 1, 'WED': 2, 'THU': 3, 'FRI': 4, 'SAT': 5, 'SUN': 6 };

  const minStart = config.startAfter ? parseInt(config.startAfter.split(':')[0]) + parseInt(config.startAfter.split(':')[1])/60 : 0;
  const maxEnd = config.endBefore ? parseInt(config.endBefore.split(':')[0]) + parseInt(config.endBefore.split(':')[1])/60 : 24;

  // Earliest start and latest end of an index's non-lecture lessons (lectures ignore the bounds).
  const getSpan = (lessons) => {
    let start = Infinity, end = -Infinity;
    for (const l of lessons) {
      if (!l.time) continue;
      if (l.type && l.type.startsWith('LEC')) continue;
      const [s, e] = l.time.split('-').map(parseTime);
      start = Math.min(start, s);
      end = Math.max(end, e);
    }
    return start === Infinity ? null : { start, end };
  };

  const checkBounds = (lessons) => {
    const span = getSpan(lessons);
    return !span || (span.start >= minStart && span.end <= maxEnd);
  };

  const formatHour = (h) => {
    const mins = Math.round(h * 60);
    return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  };

  const buildCourse = (orig, useBounds) => {
    // Indexes with identical lesson times are interchangeable for clash checks and scoring,
    // so search over one group per distinct time pattern instead of every index.
    const groups = new Map();
    for (const index of orig.indexes) {
      if (useBounds && !checkBounds(index.lessons)) continue;
      const key = index.lessons.map(l => `${l.day}-${l.time}-${l.remark || ''}`).sort().join('|');
      if (groups.has(key)) {
        groups.get(key).indexNumbers.push(index.index_number);
        continue;
      }
      // One time-slot mask per (teaching week, day), so e.g. an odd-week lab and an
      // even-week lab in the same slot don't count as a clash.
      const masks = new Array(WEEK_DAY_SLOTS).fill(0);
      for (const lesson of index.lessons) {
        if (!lesson.time) continue;
        const d = dayMap[lesson.day];
        if (d === undefined) continue;
        const slotMask = parseToBitmask(lesson.time);
        const weeks = parseWeeks(lesson.remark);
        for (let w = 1; w <= 13; w++) {
          if (weeks & (1 << w)) masks[w * 7 + d] |= slotMask;
        }
      }
      // Only the non-empty (week, day) entries are needed for the clash check.
      const slots = [];
      masks.forEach((m, k) => { if (m) slots.push([k, m]); });
      groups.set(key, { index, slots, indexNumbers: [index.index_number] });
    }
    return { courseCode: orig.courseCode || orig.course_code, groups: Array.from(groups.values()) };
  };

  const origCourses = selectedCourseCodes
    .map(code => courseData.find(c => (c.courseCode || c.course_code) === code))
    .filter(Boolean);

  if (origCourses.length === 0) return { success: false, reason: "Course data not found." };

  const coursesToGenerate = origCourses.map(c => buildCourse(c, true));

  // The smallest Day Start/End changes that would give every failing course at least one index.
  const suggestBounds = (failing) => {
    const spansOf = (orig) => orig.indexes
      .map(idx => ({ ...getSpan(idx.lessons), indexNumber: idx.index_number }))
      .filter(s => s.start !== undefined);
    const fitting = (start, end) => failing
      .map(orig => {
        const fits = spansOf(orig).filter(s => s.start >= start && s.end <= end).map(s => s.indexNumber);
        const shown = fits.slice(0, 3).join(', ') + (fits.length > 3 ? ` +${fits.length - 3} more` : '');
        return `${orig.courseCode || orig.course_code}: index ${shown}`;
      })
      .join('\n');

    const suggestions = [];
    // Only move the start earlier.
    const starts = failing.map(orig => {
      const ok = spansOf(orig).filter(s => s.end <= maxEnd);
      return ok.length ? Math.max(...ok.map(s => s.start)) : null;
    });
    if (starts.every(s => s !== null)) {
      const newStart = Math.min(...starts);
      suggestions.push({ label: `Start after ${formatHour(newStart)}`, description: fitting(newStart, maxEnd), config: { startAfter: formatHour(newStart) } });
    }
    // Only move the end later.
    const ends = failing.map(orig => {
      const ok = spansOf(orig).filter(s => s.start >= minStart);
      return ok.length ? Math.min(...ok.map(s => s.end)) : null;
    });
    if (ends.every(e => e !== null)) {
      const newEnd = Math.max(...ends);
      suggestions.push({ label: `End before ${formatHour(newEnd)}`, description: fitting(minStart, newEnd), config: { endBefore: formatHour(newEnd) } });
    }
    // Neither alone works: widen both sides by the least total amount.
    if (suggestions.length === 0) {
      let newStart = minStart, newEnd = maxEnd;
      for (const orig of failing) {
        const cost = (s) => Math.max(0, minStart - s.start) + Math.max(0, s.end - maxEnd);
        const best = spansOf(orig).sort((a, b) => cost(a) - cost(b))[0];
        newStart = Math.min(newStart, best.start);
        newEnd = Math.max(newEnd, best.end);
      }
      suggestions.push({
        label: `Use ${formatHour(newStart)} to ${formatHour(newEnd)}`,
        description: fitting(newStart, newEnd),
        config: { startAfter: formatHour(newStart), endBefore: formatHour(newEnd) }
      });
    }
    return suggestions;
  };

  const failing = origCourses.filter((_, i) => coursesToGenerate[i].groups.length === 0);
  if (failing.length > 0) {
    const codes = failing.map(c => c.courseCode || c.course_code).join(', ');
    return {
      success: false,
      reason: `Could not generate timetable. ${codes} ${failing.length > 1 ? 'have' : 'has'} no classes that fit within your Day Start/End times.\n\nThe smallest change that would work:`,
      suggestions: suggestBounds(failing)
    };
  }

  // Backtracking search over the courses, fewest options first. Returns up to maxResults
  // clash-free schedules; aborted is set if a limit was hit.
  const search = (courses, maxResults, maxIterations) => {
    const ordered = [...courses].sort((a, b) => a.groups.length - b.groups.length);
    const schedules = [];
    let iterations = 0;
    let aborted = false;

    const dfs = (courseIdx, currentMasks, currentSchedule) => {
      if (aborted) return;
      iterations++;
      if (iterations > maxIterations) {
        aborted = true;
        return;
      }

      if (courseIdx === ordered.length) {
        schedules.push([...currentSchedule]);
        if (schedules.length >= maxResults) aborted = true;
        return;
      }

      const course = ordered[courseIdx];
      for (const group of course.groups) {
        if (aborted) break;

        let clash = false;
        for (const [k, m] of group.slots) {
          if ((currentMasks[k] & m) !== 0) {
            clash = true;
            break;
          }
        }
        if (clash) continue;

        const newMasks = currentMasks.slice();
        for (const [k, m] of group.slots) newMasks[k] |= m;

        currentSchedule.push({ courseCode: course.courseCode, index: group.index, alternatives: group.indexNumbers });
        dfs(courseIdx + 1, newMasks, currentSchedule);
        currentSchedule.pop();
      }
    };

    dfs(0, new Array(WEEK_DAY_SLOTS).fill(0), []);
    return { schedules, aborted };
  };

  const { schedules: validSchedules, aborted } = search(coursesToGenerate, 10000, 5000000);

  if (aborted && validSchedules.length === 0) {
    return { success: false, reason: "The generator timed out while searching because there are too many complex combinations. Please try removing a course or restricting your time bounds further." };
  }

  if (validSchedules.length === 0) {
    // Find what is blocking: rerun the search without each course, and without the time bounds.
    const fits = (courses) => search(courses, 1, 500000).schedules.length > 0;
    const suggestions = [];

    const culprits = coursesToGenerate
      .filter(c => fits(coursesToGenerate.filter(other => other !== c)))
      .map(c => c.courseCode);
    for (const code of culprits.slice(0, 3)) {
      suggestions.push({ label: `Remove ${code}`, description: 'Your other courses fit together without it.', removeCourse: code });
    }

    if (config.startAfter || config.endBefore) {
      const unbounded = origCourses.map(c => buildCourse(c, false));
      if (fits(unbounded)) {
        // Widest window any selected index needs, so the time inputs show real values.
        const spans = origCourses.flatMap(c => c.indexes.map(idx => getSpan(idx.lessons))).filter(Boolean);
        // Never narrower than what the user already had.
        let earliest = Math.min(...spans.map(s => s.start));
        let latest = Math.max(...spans.map(s => s.end));
        if (config.startAfter) earliest = Math.min(earliest, minStart);
        if (config.endBefore) latest = Math.max(latest, maxEnd);
        const start = formatHour(earliest);
        const end = formatHour(latest);
        suggestions.push({ label: `Widen times to ${start} - ${end}`, description: 'Keeps all your courses.', config: { startAfter: start, endBefore: end } });
      }
    }

    let reason = "Could not generate timetable. The selected courses have unavoidable clashes with each other.";
    if (culprits.length === 2) reason = `Could not generate timetable. ${culprits[0]} and ${culprits[1]} can't fit together.`;
    else if (culprits.length === 1) reason = `Could not generate timetable. ${culprits[0]} clashes with your other courses.`;
    reason += suggestions.length
      ? "\n\nThese changes would work:"
      : "\n\nNo single course removal fixes this. Try removing two courses.";

    return { success: false, reason, suggestions };
  }

  const uniqueSchedules = new Map();
  for (const schedule of validSchedules) {

    let timeBlocks = [];
    for (const item of schedule) {
      for (const l of item.index.lessons) {
        timeBlocks.push(`${l.day}-${l.time}`);
      }
    }
    timeBlocks.sort();
    const hash = timeBlocks.join('|');

    if (!uniqueSchedules.has(hash)) {
      uniqueSchedules.set(hash, {
        hash,
        combinations: [schedule],
        representative: schedule
      });
    } else {
      uniqueSchedules.get(hash).combinations.push(schedule);
    }
  }

  let finalSchedules = Array.from(uniqueSchedules.values());

  const getWeightScore = (configObj, key) => {
    if (!configObj || typeof configObj !== 'object' || !configObj[key]) return 0;
    switch (configObj[key]) {
      case 'strongly_preferred': return 20;
      case 'preferred': return 10;
      case 'neutral': return 0;
      case 'not_preferred': return -10;
      case 'strongly_avoid': return -50;
      default: return 0;
    }
  };

  const calculateMetrics = (schedule) => {
    const days = { 'MON': [], 'TUE': [], 'WED': [], 'THU': [], 'FRI': [] };
    for (const item of schedule) {
      for (const l of item.index.lessons) {
        if (l.type && l.type.startsWith('LEC')) continue;
        if (days[l.day]) {
          const [start, end] = l.time.split('-').map(parseTime);
          days[l.day].push({ start, end });
        }
      }
    }

    // Every individual gap, day length and back-to-back block is collected so each one
    // is scored, instead of only looking at the average gap or the single worst day.
    const gaps = [], dayDurations = [], blocks = [];
    let freeDays = 0;

    Object.keys(days).forEach(day => {
      const lessons = days[day].sort((a, b) => a.start - b.start);
      if (lessons.length === 0) {
        freeDays++;
        return;
      }

      dayDurations.push(Math.max(...lessons.map(l => l.end)) - lessons[0].start);

      // Lessons in the same slot on different weeks overlap here, so merge by the
      // furthest end time seen so far rather than adding their durations.
      let blockStart = lessons[0].start, blockEnd = lessons[0].end;
      for (let i = 1; i < lessons.length; i++) {
        const gap = lessons[i].start - blockEnd;
        if (gap > 0) {
          gaps.push(gap);
          blocks.push(blockEnd - blockStart);
          blockStart = lessons[i].start;
        }
        blockEnd = Math.max(blockEnd, lessons[i].end);
      }
      blocks.push(blockEnd - blockStart);
    });

    return { gaps, dayDurations, blocks, freeDays };
  };

  const gapBucket = (h) => h < 1 ? '<1h' : h <= 2 ? '1-2h' : h <= 3 ? '2-3h' : h <= 4 ? '3-4h' : '>4h';
  const durationBucket = (h) => h < 2 ? '<2h' : h <= 4 ? '2-4h' : h <= 6 ? '4-6h' : h <= 8 ? '6-8h' : '>8h';
  const freeDaysBucket = (n) => n >= 3 ? '3+' : String(n);

  // Average of each item's preference score, so one bad gap or day still pulls the score down.
  const averageScore = (configObj, values, toBucket) => {
    if (!configObj || typeof configObj !== 'object' || values.length === 0) return 0;
    return values.reduce((sum, v) => sum + getWeightScore(configObj, toBucket(v)), 0) / values.length;
  };

  const scoreSchedule = (scheduleObj) => {
    const metrics = calculateMetrics(scheduleObj.representative);
    // No gaps at all scores like the shortest gap bucket, as before.
    const score =
      averageScore(config.gaps, metrics.gaps.length ? metrics.gaps : [0], gapBucket) +
      averageScore(config.dayDuration, metrics.dayDurations, durationBucket) +
      averageScore(config.consecutiveClasses, metrics.blocks, durationBucket) +
      getWeightScore(config.freeDays, freeDaysBucket(metrics.freeDays));
    scheduleObj.score = score;
    return score;
  };

  for (const s of finalSchedules) {
    scoreSchedule(s);
  }

  finalSchedules.sort((a, b) => b.score - a.score);

  if (finalSchedules.length === 0) {
    return { success: false, reason: "Could not generate any valid schedules after deduplication." };
  }

  const maxScore = finalSchedules[0].score;
  // Within 20% of the best score; using abs() keeps this correct when the best score is negative.
  const topTier = finalSchedules.filter(s => s.score >= maxScore - Math.abs(maxScore) * 0.2);

  for (let i = topTier.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [topTier[i], topTier[j]] = [topTier[j], topTier[i]];
  }

  finalSchedules.splice(0, topTier.length, ...topTier);

  const plans = finalSchedules.slice(0, 1).map(s => {
    const mapped = {};
    const alternatives = {};
    for (const item of s.representative) {
      mapped[item.courseCode] = item.index.index_number;
      alternatives[item.courseCode] = item.alternatives;
    }
    return {
      combinations: s.combinations,
      selectedIndexes: mapped,
      alternatives,
      score: s.score
    };
  });

  return { success: true, plans };
};
