import { describe, expect, it } from 'vitest';
import { moveChapter } from '../src/model/chapters';

const subject = {
  chapters: [
    { id: 'a', title: 'A' },
    { id: 'b', title: 'B', enabled: false },
    { id: 'c', title: 'C' },
  ],
};
const ids = (s: { chapters?: { id: string }[] }) => s.chapters?.map((c) => c.id);

describe('moveChapter', () => {
  it('swaps a chapter with its neighbour', () => {
    expect(ids(moveChapter(subject, 'b', -1))).toEqual(['b', 'a', 'c']);
    expect(ids(moveChapter(subject, 'b', 1))).toEqual(['a', 'c', 'b']);
  });

  it('keeps everything else about the chapters', () => {
    expect(moveChapter(subject, 'b', -1).chapters![0]).toEqual({ id: 'b', title: 'B', enabled: false });
    expect(ids(subject)).toEqual(['a', 'b', 'c']);
  });

  it('leaves the subject alone at the ends and for unknown chapters', () => {
    expect(moveChapter(subject, 'a', -1)).toBe(subject);
    expect(moveChapter(subject, 'c', 1)).toBe(subject);
    expect(moveChapter(subject, 'x', 1)).toBe(subject);
    expect(moveChapter({}, 'a', 1)).toEqual({});
  });
});
