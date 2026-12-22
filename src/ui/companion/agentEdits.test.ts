import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Store = typeof import('../../store/store');
let useStore: Store['useStore'];
let showAgentEdit: typeof import('./agentEdits').showAgentEdit;

beforeAll(async () => {
  const g = globalThis as { document?: unknown };
  g.document ??= { documentElement: {} };
  ({ useStore } = await import('../../store/store'));
  ({ showAgentEdit } = await import('./agentEdits'));
});

const alexandre = { id: 'a', name: 'Alexandre' };
const other = { id: 'b', name: 'Other' };
const st = () => useStore.getState();

function edit(agent: typeof alexandre | null): void {
  st().addTextClip();
  if (agent) showAgentEdit({ agent, summary: 'Added a title' });
}

beforeEach(() => {
  vi.useFakeTimers();
  st().setNotice(null);
  // Past any watcher the previous test left behind.
  vi.advanceTimersByTime(1_000);
});

describe('agent edits', () => {
  it('takes a whole burst back with one button', () => {
    const before = st().project;
    edit(alexandre);
    edit(alexandre);
    edit(alexandre);
    expect(st().notice).toContain('3');
    st().noticeAction!.run();
    expect(st().project).toBe(before);
    expect(st().notice).toBeNull();
  });

  it('never counts the user into the burst', () => {
    edit(alexandre);
    edit(null);
    const mine = st().project;
    edit(alexandre);
    st().noticeAction!.run();
    expect(st().project).toBe(mine);
  });

  it('withdraws the offer once the user has edited', () => {
    edit(alexandre);
    edit(null);
    const mine = st().project;
    vi.advanceTimersByTime(1_000);
    expect(st().notice).toBeNull();
    expect(st().project).toBe(mine);
  });

  it('leaves the project alone when its button is late', () => {
    edit(alexandre);
    const { run } = st().noticeAction!;
    edit(null);
    const mine = st().project;
    run();
    expect(st().project).toBe(mine);
  });

  it('offers nothing after an agent undid something itself', () => {
    edit(null);
    const mine = st().project;
    edit(alexandre);
    st().undo();
    showAgentEdit({ agent: alexandre, summary: 'Undid 1 step' });
    expect(st().notice).toContain('Undid 1 step');
    expect(st().noticeAction).toBeNull();
    expect(st().project).toBe(mine);
  });

  it('keeps two agents apart', () => {
    edit(alexandre);
    const first = st().project;
    edit(other);
    st().noticeAction!.run();
    expect(st().project).toBe(first);
  });
});
