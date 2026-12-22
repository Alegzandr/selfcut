import { link, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { brightness, difference, expect, ffprobe, test, thumbnail } from './companion-rig';

/** An agent working alone: files on disk, the headless engine, no tab. */

test('the tools are listed without starting anything', async ({ rig, agent }) => {
  expect(agent.client.getServerVersion()?.name).toBe('selfcut');
  expect(agent.client.getInstructions()).toContain('companion_status');
  const { tools } = await agent.client.listTools();
  const names = tools.map(({ name }) => name);
  expect(names).toEqual(
    expect.arrayContaining(['create_project', 'edit_timeline', 'preview_frames', 'render_project']),
  );
  for (const tool of tools) {
    expect(tool.description, tool.name).toBeTruthy();
    expect(tool.annotations?.openWorldHint, tool.name).toBe(false);
  }
  expect(tools.find(({ name }) => name === 'get_project')?.annotations?.readOnlyHint).toBe(true);
  expect(await rig.running()).toBe(false);

  const status = await agent.do('companion_status');
  expect(await rig.running()).toBe(true);
  expect(status.tabs).toEqual([]);
  expect(status.allowed_folders).toEqual([rig.dir]);
  expect(status.projects_without_a_tab.available).toBe(true);
  expect(status.ffmpeg.available).toBe(true);
  // Nothing an agent reads may hold the secret its process authenticates with.
  const state = await readFile(path.join(path.dirname(rig.dir), 'state', 'instance.json'), 'utf8');
  const secret = /"secret":\s*"([^"]+)"/.exec(state)?.[1];
  expect(secret).toBeTruthy();
  expect(JSON.stringify(status)).not.toContain(secret);
});

test('from an empty folder to a finished video, and back', async ({ rig, agent }) => {
  const clip = await rig.place('clip.mp4', 'rushes/clip.mp4');
  const music = await rig.place('tone.wav', 'rushes/tone.wav');
  const captions = await rig.write('talk.srt', '1\n00:00:00,200 --> 00:00:01,000\nHello there\n');

  const listed = await agent.do('list_media', { directory: rig.dir, recursive: true });
  expect(listed.files.map((file: { path: string }) => file.path).sort()).toEqual(
    [clip, music, captions].sort(),
  );

  const made = await agent.do('create_project', { name: 'Demo', aspect_ratio: '16:9' });
  expect(made.project).toBe('demo');
  expect(made.path).toBe(path.join(rig.dir, 'SelfCut', 'Projects', 'Demo.selfcut'));

  const { imported } = await agent.do('import_media', { paths: [clip], place: 'append' });
  const assetId = imported[0].asset_id as string;
  const again = await agent.do('import_media', { paths: [clip], place: 'append' });
  expect(again.imported[0]).toMatchObject({ asset_id: assetId, already_in_project: true });
  const sound = await agent.do('import_media', { paths: [captions, music] });
  await agent.do('edit_timeline', {
    summary: 'Title and music',
    operations: [
      { op: 'add_clip', asset_id: sound.imported[1].asset_id, at_ms: 0 },
      { op: 'add_text', text: 'SELFCUT', at_ms: 0, duration_ms: 500, size: 0.2, ref: 'title' },
      { op: 'set_transform', clip_ids: ['$title'], y: 0.3 },
    ],
  });
  const project = await agent.do('get_project');
  expect(project.name).toBe('Demo');
  const kinds = project.tracks.flatMap((track: { clips: { kind: string }[] }) =>
    track.clips.map(({ kind }) => kind),
  );
  expect(kinds.filter((kind: string) => kind === 'text')).toHaveLength(2);
  expect(JSON.stringify(project)).toContain('Hello there');
  const duration = project.duration_ms as number;
  expect(duration).toBeGreaterThan(1000);

  // What the agent looks at: real pictures, and not the same one twice.
  const preview = await agent.call('preview_frames', { times_ms: [100, duration - 200] });
  expect(preview.isError, preview.text).toBe(false);
  expect(preview.images).toHaveLength(2);
  const frames = [];
  for (const [i, image] of preview.images.entries()) {
    frames.push(await thumbnail(await rig.write(`frame-${i}`, image)));
  }
  expect(brightness(frames[0]!)).toBeGreaterThan(10);
  expect(brightness(frames[1]!)).toBeGreaterThan(10);
  expect(difference(frames[0]!, frames[1]!)).toBeGreaterThan(2);

  const finished = await agent.render({ preset: 'youtube-720' });
  expect(finished.path).toBe(path.join(rig.dir, 'SelfCut', 'Renders', 'Demo youtube-720.mp4'));
  const mp4 = await ffprobe(finished.path);
  const video = mp4.streams.find((stream) => stream.codec_type === 'video')!;
  expect([video.codec_name, video.width, video.height]).toEqual(['h264', 1280, 720]);
  expect(mp4.streams.some((stream) => stream.codec_name === 'aac')).toBe(true);
  expect(Number(mp4.format.duration) * 1000).toBeGreaterThan(duration - 100);
  expect(Number(mp4.format.duration) * 1000).toBeLessThan(duration + 200);
  // The file shows what the preview showed.
  expect(difference(await thumbnail(finished.path, 0.1), frames[0]!)).toBeLessThan(12);

  const master = await agent.render({
    native_format: 'prores422hq',
    resolution: '720',
    range: { start_ms: 0, end_ms: 500 },
  });
  const mov = await ffprobe(master.path);
  const prores = mov.streams.find((stream) => stream.codec_type === 'video')!;
  expect([prores.codec_name, prores.width, prores.height]).toEqual(['prores', 1280, 720]);
  expect(prores.pix_fmt).toContain('yuv422p10');
  expect(prores.color_space).toBe('bt709');
  expect(mov.streams.some((stream) => stream.codec_name.startsWith('pcm'))).toBe(true);
  expect(Number(mov.format.duration)).toBeCloseTo(0.5, 1);
  expect(difference(await thumbnail(master.path, 0.1), frames[0]!)).toBeLessThan(12);

  // Rendering twice makes two files.
  const once = await agent.render({ preset: 'mp3-128' });
  const twice = await agent.render({ preset: 'mp3-128' });
  expect(twice.path).not.toBe(once.path);
  expect((await ffprobe(twice.path)).streams[0]!.codec_name).toBe('mp3');

  // Closed and opened again: the same project, with its sources.
  await agent.do('close_project');
  const saved = JSON.parse(await readFile(made.path, 'utf8'));
  expect(saved.format).toBe('selfcut-project');
  expect(JSON.stringify(saved)).not.toContain(rig.dir);
  const opened = await agent.do('open_project', { path: made.path });
  expect(opened.missing_media).toEqual([]);
  const reopened = await agent.do('get_project');
  expect(reopened.tracks).toEqual(project.tracks);
  expect(reopened.assets.find((asset: { id: string }) => asset.id === assetId).missing).toBeUndefined();
  await agent.do('edit_timeline', { operations: [{ op: 'rename_project', name: 'Demo 2' }] });
  await agent.do('history', { action: 'undo' });
  expect((await agent.do('get_project')).name).toBe('Demo');
});

test('captions, then a vertical version next to the original', async ({ rig, agent }) => {
  const clip = await rig.place('clip.mp4');
  const captions = await rig.write('talk.srt', '1\n00:00:00,200 --> 00:00:02,000\nHello there\n');
  await agent.do('create_project', { name: 'Talk', aspect_ratio: '16:9' });
  await agent.do('import_media', { paths: [clip], place: 'append' });
  const plain = await agent.call('preview_frames', { times_ms: [1000] });
  const { imported } = await agent.do('import_media', { paths: [captions] });
  expect(imported[0]).toMatchObject({ kind: 'captions', cues: 1 });
  const captioned = await agent.call('preview_frames', { times_ms: [1000] });
  expect(captioned.images[0]!.equals(plain.images[0]!)).toBe(false);

  const copy = path.join(rig.dir, 'Talk vertical.selfcut');
  await agent.do('save_project_as', { path: copy });
  // Saving a copy is not moving to it.
  expect((await agent.do('get_project')).project).toBe('talk');
  await agent.do('open_project', { path: copy });
  await agent.do('edit_timeline', { operations: [{ op: 'set_aspect_ratio', aspect_ratio: '9:16' }] });
  const { path: file } = await agent.render({ preset: 'tiktok-1080', range: { start_ms: 0, end_ms: 500 } });
  const video = (await ffprobe(file)).streams.find((stream) => stream.codec_type === 'video')!;
  expect([video.width, video.height]).toEqual([1080, 1920]);
  expect((await agent.do('get_project', { project: 'talk' })).aspect_ratio).toBe('16:9');
});

test('a call that cannot work says how to make it work', async ({ rig, agent }) => {
  expect(await agent.refused('get_project')).toContain('create_project');
  expect(await agent.refused('create_project', { name: 'x', aspect_ratio: '3:2' })).toContain('"9:16"');
  expect(await agent.refused('open_project', { path: '/etc/passwd' })).toContain('.selfcut');
  expect(await agent.refused('list_media', { directory: '/etc' })).toContain('outside');
  const clip = await rig.place('clip.mp4');
  await agent.do('create_project', { name: 'Errors' });
  expect(await agent.refused('import_media', { paths: [clip, `${rig.dir}/no.mp4`] })).toContain('no.mp4');
  expect((await agent.do('get_project')).assets).toEqual([]);
  expect(
    await agent.refused('edit_timeline', { operations: [{ op: 'delete_clips', clip_ids: ['nope'] }] }),
  ).toContain('nope');
  expect(await agent.refused('edit_timeline', { operations: [{ op: 'explode' }] })).toContain('add_clip');
  await agent.do('import_media', { paths: [clip], place: 'append' });
  expect(await agent.refused('render_project', { preset: 'tiktok-1080' })).toContain('9:16');
  expect(await agent.refused('render_project', { path: clip })).toContain('overwrite');
  expect(await agent.refused('get_job', { job_id: 'nope' })).toContain('list_jobs');
});

test('footage survives an agent that asks to replace it', async ({ rig, agent }) => {
  const clip = await rig.place('clip.mp4');
  const before = await readFile(clip);
  const alias = path.join(rig.dir, 'alias.mp4');
  await link(clip, alias);
  await agent.do('create_project', { name: 'Careful' });
  await agent.do('import_media', { paths: [clip], place: 'append' });
  for (const target of [clip, alias]) {
    const text = await agent.refused('render_project', { path: target, overwrite: true });
    expect(text).toContain('is_a_source');
  }
  expect((await readFile(clip)).equals(before)).toBe(true);
});

test('an agent keeps to its own folder, whoever started the Companion', async ({ rig, agent }) => {
  const secret = await rig.place('clip.mp4', 'private/clip.mp4');
  await agent.do('create_project', { name: 'Wide' });
  await agent.do('import_media', { paths: [secret], place: 'append' });
  const work = path.join(rig.dir, 'work');
  await mkdir(work);
  const confined = await rig.connect('confined', work);
  const status = await confined.do('companion_status');
  expect(status.allowed_folders).toEqual([work]);
  expect(status.open_projects).toEqual([]);
  await confined.refused('get_project', { project: 'wide' });
  const made = await confined.do('create_project', { name: 'Narrow' });
  expect(made.path.startsWith(work + path.sep)).toBe(true);
  expect(await confined.refused('import_media', { paths: [secret] })).toContain('outside');

  // And the other way round: started by the confined one, it still serves all.
  await rig.command('quit');
  await expect.poll(() => rig.running()).toBe(false);
  await confined.do('get_project');
  expect((await agent.do('companion_status')).allowed_folders).toEqual([rig.dir]);
  expect((await agent.do('get_project')).name).toBe('Wide');
});

test('a project of a newer editor is left as it is', async ({ rig, agent }) => {
  const clip = await rig.place('clip.mp4');
  const { path: file } = await agent.do('create_project', { name: 'Newer' });
  await agent.do('import_media', { paths: [clip], place: 'append' });
  await agent.do('close_project');
  const document = JSON.parse(await readFile(file, 'utf8'));
  document.assets[0].proxy = 'clip-proxy.mp4';
  const text = JSON.stringify(document);
  await writeFile(file, text);
  await agent.do('open_project', { path: file });
  const operations = [{ op: 'add_text', text: 'x', at_ms: 0 }];
  expect(await agent.refused('edit_timeline', { operations })).toContain('assets.proxy');
  await agent.do('close_project');
  expect(await readFile(file, 'utf8')).toBe(text);
});

test('a render reports, can be stopped, and frees the project', async ({ rig, agent }) => {
  const clip = await rig.place('clip.mp4');
  await agent.do('create_project', { name: 'Long' });
  await agent.do('import_media', { paths: [clip, clip], place: 'append' });
  const operations = Array.from({ length: 12 }, () => ({ op: 'add_clip', asset_id: '' }));
  const [asset] = (await agent.do('get_project')).assets;
  await agent.do('edit_timeline', {
    operations: operations.map((operation) => ({ ...operation, asset_id: asset.id })),
  });
  const job = await agent.do('render_project', { preset: 'youtube-4k', wait_seconds: 0 });
  expect(job.state).toBe('running');
  expect(await agent.refused('render_project')).toContain(job.job_id);
  expect(await agent.refused('create_project', { name: 'Other' })).toContain(job.job_id);
  const seen: number[] = [];
  await agent.call(
    'get_job',
    { job_id: job.job_id, wait_seconds: 5 },
    { onprogress: ({ progress }) => seen.push(progress) },
  );
  expect(seen.length).toBeGreaterThan(0);
  expect(seen).toEqual([...seen].sort((a, b) => a - b));
  // An edit made meanwhile is a new version of the project, not of the render.
  await agent.do('edit_timeline', { operations: [{ op: 'rename_project', name: 'Longer' }] });
  const stopped = await agent.do('cancel_job', { job_id: job.job_id });
  expect(stopped.state).toBe('cancelled');
  await agent.do('create_project', { name: 'Other' });

  // Giving up on the call that started a render gives up on the render.
  await agent.do('open_project', { path: path.join(rig.dir, 'SelfCut/Projects/Long.selfcut') });
  const giveUp = new AbortController();
  setTimeout(() => giveUp.abort(), 1500);
  const call = agent.call('render_project', { preset: 'youtube-4k' }, { signal: giveUp.signal });
  await expect(call).rejects.toThrow();
  await expect
    .poll(async () => (await agent.do('list_jobs')).jobs[0].state, { timeout: 20_000 })
    .toBe('cancelled');
  expect((await agent.do('list_media', { directory: rig.dir, recursive: true })).files).toHaveLength(3);
});

test('two agents, a restart in between, and nobody loses their place', async ({ rig, agent }) => {
  const other = await rig.connect('other');
  await agent.do('create_project', { name: 'First' });
  await other.do('create_project', { name: 'Second' });
  await agent.do('edit_timeline', { operations: [{ op: 'add_text', text: 'from the first', at_ms: 0 }] });
  await other.do('edit_timeline', { operations: [{ op: 'add_text', text: 'from the second', at_ms: 0 }] });

  await rig.command('quit');
  await expect.poll(() => rig.running()).toBe(false);
  // The next call starts it again, and goes to the project it always did.
  const first = await agent.do('get_project');
  expect(first.name).toBe('First');
  expect(JSON.stringify(first)).toContain('from the first');
  expect(JSON.stringify(await other.do('get_project'))).toContain('from the second');
});

test('a manifest dressed as a video is refused, for a reason that can be read', async ({ rig, agent }) => {
  const secret = await rig.place('clip.mp4', 'secret.mp4');
  const list = await rig.write('film.avi', `ffconcat version 1.0\nfile ${path.basename(secret)}\n`);
  await agent.do('create_project', { name: 'Trap' });
  const refused = await agent.call('import_media', { paths: [list] });
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain('ffmpeg');
  expect(refused.text).not.toContain('converter could not load');
});
