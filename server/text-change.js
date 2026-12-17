/**
 * What changed in the words of an artifact between two versions, for a person reading its history.
 */

import { visibleTextRuns } from './text-edits.js';

const MAX_LENGTH = 200;

/**
 * The words of `before` that `after` replaced, and the words it put there. Words only added or
 * removed leave one side empty; a change of markup, style or script leaves both empty. Several
 * changes are given as one, from the first to the last.
 *
 * @returns {{ before: string, after: string } | null}  null for an image, which has no words
 */
export function describeTextChange(type, before, after) {
  if (type === 'image') return null;
  const old = wordsOf(type, before);
  const current = wordsOf(type, after);
  const shorter = Math.min(old.length, current.length);
  let start = 0;
  while (start < shorter && old[start] === current[start]) start++;
  let end = 0;
  while (end < shorter - start && old.at(-1 - end) === current.at(-1 - end)) end++;
  const changed = (words) => shorten(words.slice(start, words.length - end).join(' '));
  return { before: changed(old), after: changed(current) };
}

// A Markdown document's source is its text.
function wordsOf(type, content) {
  const text = type === 'markdown' ? content : visibleTextRuns(content).map((run) => run.text).join(' ');
  return text.split(/\s+/).filter(Boolean);
}

function shorten(text) {
  return text.length > MAX_LENGTH ? `${text.slice(0, MAX_LENGTH)}…` : text;
}
