import { describe, expect, it } from 'vitest';
import { emptyState, pull, push, readChangelog, type SharedTree } from '../src/sharing/shared';
import { check } from '../src/model/validate';
import type { Dojo, LoadedPack } from '../src/model/types';

const pack = (over: Partial<LoadedPack> = {}): LoadedPack => ({
  pack: { schemaVersion: 1, id: 'p', title: 'P', subjects: [], ...(over.pack ?? {}) },
  subjects: over.subjects ?? [],
  dojos: over.dojos ?? [],
});

const dojo: Dojo = { id: 'sql', subject: 'db', title: 'SQL', procedure: 'Write queries', promptTemplate: 'x' };

/** Alice has db with a chapter and a dojo; she pushes into an empty repo. */
function aliceRepo(): { tree: SharedTree; alice: LoadedPack } {
  const alice = pack({
    pack: { schemaVersion: 1, id: 'a', title: 'A', subjects: ['db'], dojos: ['sql'] },
    subjects: [
      {
        id: 'db',
        name: 'Databases',
        exam: { format: 'written' },
        chapters: [{ id: 'ch1', title: 'Chapter 1' }],
        topics: [
          {
            id: 'nf',
            title: 'Normal forms',
            status: 'solid',
            chapter: 'ch1',
            history: [{ date: '2026-10-01', score: 5, source: 'quiz' }],
            questions: [
              { id: 'q1', prompt: 'Why 3NF?', answer: '- a', stats: { seen: 3, recent: [5, 5, 5], last: '2026-10-01' } },
              { id: 'q2', prompt: 'Private', blocked: true },
            ],
          },
        ],
      },
    ],
    dojos: [dojo],
  });
  const r = push(alice, new Map(), emptyState(), { subjects: ['db'], author: 'alice', now: '2026-10-18T10:00:00Z' });
  return { tree: r.tree, alice };
}

describe('sharing', () => {
  it('push writes content only, in the folder layout, with a changelog', () => {
    const { tree } = aliceRepo();
    expect([...tree.keys()].sort()).toEqual(['changelog.jsonl', 'db/ch1/chapter.json', 'db/ch1/topics/nf.json', 'db/dojos/sql.json', 'db/subject.json', 'repo.json']);
    const t = tree.get('db/ch1/topics/nf.json')!;
    expect(t).toContain('Why 3NF?');
    expect(t).not.toMatch(/stats|blocked|history|Private|status/);
    expect(readChangelog(tree).map((l) => `${l.action}:${l.kind}`)).toEqual(expect.arrayContaining(['add:card', 'add:topic', 'add:dojo', 'add:chapter']));
  });

  it('pull gives a friend a valid subject; chapters start switched off', () => {
    const { tree } = aliceRepo();
    const bob = pull(pack(), tree, emptyState());
    const s = bob.loaded.subjects[0];
    expect(bob.loaded.pack.subjects).toEqual(['db']);
    expect(bob.loaded.pack.dojos).toEqual(['sql']);
    expect(s.topics[0]).toMatchObject({ id: 'nf', status: 'new', chapter: 'ch1' });
    expect(s.topics[0].questions).toHaveLength(1);
    expect(s.chapters).toEqual([{ id: 'ch1', title: 'Chapter 1', enabled: false }]);
    expect(check('subject', s)).toBeNull();
    expect(check('dojo', bob.loaded.dojos[0])).toBeNull();
    expect(pull(pack(), tree, emptyState(), { enableNewChapters: true }).loaded.subjects[0].chapters![0].enabled).toBe(true);
  });

  it('a second pull changes nothing; a blocked card is never re-added or overwritten', () => {
    const { tree } = aliceRepo();
    const first = pull(pack(), tree, emptyState());
    const blocked = structuredClone(first.loaded);
    blocked.subjects[0].topics[0].questions![0].blocked = true;
    const again = pull(blocked, tree, first.state);
    expect(again.changed).toBe(false);
    expect(again.loaded.subjects[0].topics[0].questions![0].blocked).toBe(true);
  });

  it('takes upstream edits for untouched cards, keeps local edits on conflict', () => {
    const { tree, alice } = aliceRepo();
    const bob0 = pull(pack(), tree, emptyState());
    // Alice edits the card and pushes again
    const a2 = structuredClone(alice);
    a2.subjects[0].topics[0].questions![0].prompt = 'Why 3NF, really?';
    const r2 = push(a2, tree, emptyState(), { subjects: ['db'] }); // alice's own state is not needed to see the edit as an update
    expect(r2.report.join()).toContain('pull first'); // stale state: protects against overwriting
    // with Alice's real state the edit goes through
    const aState = push(alice, new Map(), emptyState(), { subjects: ['db'] }).state;
    const r3 = push(a2, tree, aState);
    expect(r3.tree.get('db/ch1/topics/nf.json')).toContain('really');
    const bob1 = pull(bob0.loaded, r3.tree, bob0.state);
    expect(bob1.loaded.subjects[0].topics[0].questions![0].prompt).toBe('Why 3NF, really?');
    // Bob edits locally, Alice edits again: conflict, Bob keeps his
    const bobEdit = structuredClone(bob1.loaded);
    bobEdit.subjects[0].topics[0].questions![0].prompt = 'Bob wording';
    const a3 = structuredClone(a2);
    a3.subjects[0].topics[0].questions![0].prompt = 'Alice again';
    const r4 = push(a3, r3.tree, r3.state);
    const bob2 = pull(bobEdit, r4.tree, bob1.state);
    expect(bob2.loaded.subjects[0].topics[0].questions![0].prompt).toBe('Bob wording');
    expect(bob2.report.join()).toContain('kept yours');
  });

  it('pushes new local cards, keeps stats and blocks home, and refuses unlisted subjects', () => {
    const { tree } = aliceRepo();
    const bob0 = pull(pack(), tree, emptyState());
    const bob = structuredClone(bob0.loaded);
    bob.subjects[0].topics[0].questions!.push({ id: 'bob1', prompt: 'New from Bob', stats: { seen: 1, recent: [0] } });
    bob.subjects.push({ id: 'secret', name: 'Secret', exam: { format: 'unknown' }, topics: [] });
    const r = push(bob, tree, bob0.state);
    expect(r.tree.get('db/ch1/topics/nf.json')).toContain('New from Bob');
    expect(r.tree.get('db/ch1/topics/nf.json')).not.toContain('stats');
    expect([...r.tree.keys()].some((k) => k.startsWith('secret/'))).toBe(false);
    expect(r.report.join()).toContain('not in the repo');
    expect(push(bob, r.tree, r.state).written).toEqual([]);
  });

  it('shares exam dates, but not notes or aids', () => {
    const { tree, alice } = aliceRepo();
    const a = structuredClone(alice);
    a.subjects[0].exam = { format: 'written', date: '2026-12-16', time: '09:30', durationMinutes: 90, location: '136.1B', aids: ['Cheat sheet'], notes: 'laut Alice unklar' };
    const r = push(a, tree, emptyState(), { now: '2026-10-19T10:00:00Z' });
    const file = r.tree.get('db/subject.json')!;
    expect(JSON.parse(file)).toEqual({ id: 'db', name: 'Databases', exam: { format: 'written', date: '2026-12-16', time: '09:30', durationMinutes: 90, location: '136.1B' } });
    expect(readChangelog(r.tree).at(-1)).toMatchObject({ action: 'update', kind: 'subject' });
    expect(push(a, r.tree, r.state).written).toEqual([]);

    const bob = pull(pack(), r.tree, emptyState());
    expect(bob.loaded.subjects[0].exam).toMatchObject({ date: '2026-12-16', location: '136.1B', format: 'written' });
    expect(bob.loaded.subjects[0].exam.notes).toBeUndefined();
    expect(bob.report.join()).toContain('exam on 2026-12-16');
    expect(push(bob.loaded, r.tree, bob.state).written).toEqual([]);
  });

  it('a pack without a date gets one and keeps its own notes; a moved date comes through; an own date stays', () => {
    const { tree, alice } = aliceRepo();
    const a = structuredClone(alice);
    a.subjects[0].exam = { format: 'written', date: '2026-12-16' };
    const r = push(a, tree, emptyState());

    const bob0 = pull(pack(), tree, emptyState());
    const bobPack = structuredClone(bob0.loaded);
    bobPack.subjects[0].exam.notes = 'mine';
    const bob1 = pull(bobPack, r.tree, bob0.state);
    expect(bob1.loaded.subjects[0].exam).toMatchObject({ date: '2026-12-16', notes: 'mine' });

    const moved = new Map(r.tree);
    moved.set('db/subject.json', JSON.stringify({ id: 'db', name: 'Databases', exam: { format: 'written', date: '2026-12-20' } }));
    const bob2 = pull(bob1.loaded, moved, bob1.state);
    expect(bob2.loaded.subjects[0].exam).toMatchObject({ date: '2026-12-20', notes: 'mine' });

    const own = structuredClone(bob1.loaded);
    own.subjects[0].exam.date = '2026-12-01';
    expect(pull(own, moved, bob1.state).loaded.subjects[0].exam.date).toBe('2026-12-01');
    const conflict = push(own, moved, bob1.state);
    expect(conflict.written).toEqual([]);
    expect(conflict.report.join()).toContain('pull first');
  });

  it('a card removed upstream stays with the learner but is not pushed back', () => {
    const { tree } = aliceRepo();
    const bob0 = pull(pack(), tree, emptyState());
    const t2 = new Map(tree);
    t2.set('db/ch1/topics/nf.json', JSON.stringify({ id: 'nf', title: 'Normal forms', questions: [] }));
    const bob1 = pull(bob0.loaded, t2, bob0.state);
    expect(bob1.loaded.subjects[0].topics[0].questions).toHaveLength(1);
    expect(push(bob1.loaded, t2, bob1.state).written).toEqual([]);
  });
  it('topic notes stay private: never pushed, repo notes come in once and local notes survive pulls', () => {
    const { tree, alice } = aliceRepo();
    const withNotes = structuredClone(alice);
    withNotes.subjects[0].topics[0].notes = 'Stand 26.10.: falsch';
    const r = push(withNotes, tree, emptyState(), { subjects: ['db'], author: 'alice', now: '2026-10-19T10:00:00Z' });
    expect(r.tree.get('db/ch1/topics/nf.json')).not.toContain('Stand 26.10.');

    const repo = new Map(r.tree);
    const f = JSON.parse(repo.get('db/ch1/topics/nf.json')!);
    repo.set('db/ch1/topics/nf.json', JSON.stringify({ ...f, notes: 'Shared hint' }));
    const bob = pull(pack(), repo, emptyState());
    expect(bob.loaded.subjects[0].topics[0].notes).toBe('Shared hint');

    const bobLocal = structuredClone(bob.loaded);
    bobLocal.subjects[0].topics[0].notes = 'my own';
    const again = pull(bobLocal, repo, bob.state);
    expect(again.loaded.subjects[0].topics[0].notes).toBe('my own');
    const back = push(bobLocal, repo, bob.state, { subjects: ['db'], author: 'bob', now: '2026-10-20T10:00:00Z' });
    expect(back.tree.get('db/ch1/topics/nf.json')).toContain('Shared hint');
    expect(back.tree.get('db/ch1/topics/nf.json')).not.toContain('my own');
  });
});

describe('chapters from the repo', () => {
  const itr = (chapters: LoadedPack['subjects'][0]['chapters']) =>
    pack({ pack: { schemaVersion: 1, id: 'p', title: 'P', subjects: ['itr'] }, subjects: [{ id: 'itr', name: 'IT-Recht', exam: { format: 'written' }, chapters, topics: [] }] });
  const tree = (extra: Record<string, string>): SharedTree =>
    new Map(Object.entries({ 'itr/subject.json': JSON.stringify({ id: 'itr', name: 'IT-Recht' }), ...extra }));
  const chapter = (id: string, order?: number) => ({ [`itr/${id}/chapter.json`]: JSON.stringify({ id, title: id.toUpperCase(), ...(order !== undefined ? { order } : {}) }) });

  it('puts a new chapter where the repo has it and leaves it switched off', () => {
    const local = itr([{ id: 't1', title: 'T1', enabled: true }, { id: 't2', title: 'T2', enabled: false }]);
    const res = pull(local, tree({ ...chapter('t1', 0), ...chapter('t1b', 1), ...chapter('t2', 2), ...chapter('t3', 3) }), emptyState());
    const out = res.loaded.subjects[0].chapters!;
    expect(out.map((c) => c.id)).toEqual(['t1', 't1b', 't2', 't3']);
    expect(out.find((c) => c.id === 't1b')?.enabled).toBe(false);
    expect(out.find((c) => c.id === 't1')?.enabled).toBe(true);
    expect(res.subjects).toEqual(['itr']);
  });

  it('keeps chapters only the person has in their place', () => {
    const local = itr([{ id: 'mine', title: 'Mine' }, { id: 't2', title: 'T2' }]);
    const out = pull(local, tree({ ...chapter('t1', 0), ...chapter('t2', 1) }), emptyState()).loaded.subjects[0].chapters!;
    expect(out.map((c) => c.id)).toEqual(['mine', 't1', 't2']);
  });

  it("keeps the person's own order of chapters the repo also has", () => {
    const local = itr([{ id: 't2', title: 'T2' }, { id: 't1', title: 'T1' }]);
    const out = pull(local, tree({ ...chapter('t1', 0), ...chapter('t2', 1) }), emptyState()).loaded.subjects[0].chapters!;
    expect(out.map((c) => c.id)).toEqual(['t2', 't1']);
  });

  it('treats a folder without chapter.json as a switched-off chapter', () => {
    const repo = tree({ 'itr/teil-8/topics/neu.json': JSON.stringify({ id: 'neu', title: 'Neu', questions: [{ id: 'q', prompt: 'Warum?' }] }) });
    const res = pull(itr([]), repo, emptyState());
    const s = res.loaded.subjects[0];
    expect(s.chapters).toEqual([{ id: 'teil-8', title: 'teil-8', enabled: false }]);
    expect(s.topics[0].chapter).toBe('teil-8');
    expect(check('subject', s)).toBeNull();
  });

  it('reports no subject when nothing came in', () => {
    const local = itr([{ id: 't1', title: 'T1' }]);
    const first = pull(local, tree(chapter('t1', 0)), emptyState());
    expect(pull(first.loaded, tree(chapter('t1', 0)), first.state).subjects).toEqual([]);
  });
});

