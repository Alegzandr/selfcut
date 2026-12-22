/**
 * The footage of the documentation's pictures.
 *
 * Drawn here rather than filmed: nobody's face, no licence, no brand, and the
 * same files on every machine. Each scene is a few flat layers rendered once by
 * Chromium, then moved about by ffmpeg, which also makes the sound.
 *
 * Needs `ffmpeg` on the PATH.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const W = 1920;
const H = 1080;

const svg = (body, w = W, h = H) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;

const gradient = (id, from, to, x2 = 0, y2 = 1) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>`;

/** A shelf of books whose widths and colours come from their index. */
function shelf(x, y, count) {
  const colors = ['#d98e5f', '#4f7c82', '#e8d3b0', '#a8553f', '#2f5560', '#c9a45c'];
  let at = x;
  let out = `<rect x="${x - 20}" y="${y}" width="${count * 34 + 40}" height="16" rx="4" fill="#5d3f30"/>`;
  for (let i = 0; i < count; i++) {
    const w = 20 + ((i * 7) % 16);
    const h = 110 + ((i * 37) % 60);
    out += `<rect x="${at}" y="${y - h}" width="${w}" height="${h}" rx="3" fill="${colors[(i * 5) % colors.length]}"/>`;
    at += w + 4;
  }
  return out;
}

const ROOM = svg(`
  <defs>${gradient('wall', '#8a5a44', '#4a2f2a', 1, 1)}
    <radialGradient id="glow"><stop offset="0" stop-color="#ffd9a0" stop-opacity=".85"/><stop offset="1" stop-color="#ffd9a0" stop-opacity="0"/></radialGradient></defs>
  <rect width="${W}" height="${H}" fill="url(#wall)"/>
  ${shelf(1280, 330, 14)}${shelf(1280, 590, 11)}
  <circle cx="330" cy="330" r="420" fill="url(#glow)"/>
  <path d="M250 300h160l50 130H200z" fill="#ffe7bf"/><rect x="322" y="430" width="16" height="420" fill="#3b2723"/>
  <rect y="850" width="${W}" height="230" fill="#33211e"/>
  <g fill="#3f6b52"><path d="M1600 900q-90-190-10-330 60 130 10 330z"/><path d="M1600 900q-10-210 120-280 0 160-120 280z"/><path d="M1600 900q-130-70-170-230 130 40 170 230z"/></g>
  <path d="M1530 880h140l-20 150h-100z" fill="#c9744f"/>`);

const person = (shirt, hair) => `
  <path d="M430 1090c0-250 140-330 330-350h200c190 20 330 100 330 350z" fill="${shirt}"/>
  <path d="M770 640h180v130q-90 80-180 0z" fill="#c98b69"/>
  <ellipse cx="860" cy="480" rx="168" ry="205" fill="#dfa27e"/>
  <path d="M680 470q-20-240 190-245 210 0 170 255-30-110-110-140-120 40-215 10-25 40-35 120z" fill="${hair}"/>
  <circle cx="800" cy="480" r="14" fill="#33211e"/><circle cx="925" cy="480" r="14" fill="#33211e"/>
  <path d="M775 440q25-16 50 0M900 440q25-16 50 0" stroke="#33211e" stroke-width="9" fill="none" stroke-linecap="round"/>
  <path d="M815 585q47 40 95 0" stroke="#8d4a3a" stroke-width="12" fill="none" stroke-linecap="round"/>`;

const SPEAKER = svg(person('#2f5d73', '#3b2723'));

const MICROPHONE = svg(`
  <path d="M1240 1080V820q0-60-60-60h-60" stroke="#17181b" stroke-width="22" fill="none"/>
  <rect x="1000" y="710" width="150" height="96" rx="46" fill="#1d1f24"/><rect x="1006" y="716" width="70" height="84" rx="40" fill="#3a3e47"/>`);

/** Wider than the frame, so that ffmpeg has somewhere to pan to. */
const VALLEY_W = 2500;
const VALLEY = svg(
  `<defs>${gradient('sky', '#f6b26b', '#6d8fb5')}${gradient('lake', '#7fa6bf', '#28465c')}</defs>
  <rect width="${VALLEY_W}" height="${H}" fill="url(#sky)"/>
  <circle cx="1650" cy="330" r="95" fill="#fff1cf"/>
  <path d="M0 640l330-300 260 230 300-360 380 380 260-230 340 290 280-240 350 270v400H0z" fill="#5f7f9c"/>
  <path d="M590 570l300-360 170 170-90 60-70-50-90 100z" fill="#f4f7fa"/>
  <path d="M0 760l400-200 420 220 380-190 480 220 420-190 400 180v300H0z" fill="#34566b"/>
  <rect y="800" width="${VALLEY_W}" height="280" fill="url(#lake)"/>
  <path d="M0 830q600-70 1250-10t1250-20v60H0z" fill="#274a3c"/>
  ${Array.from({ length: 26 }, (_, i) => {
    const x = 40 + i * 97;
    const h = 90 + ((i * 53) % 80);
    return `<path d="M${x} ${845 - h}l34 ${h}h-68z" fill="${i % 2 ? '#1f3f33' : '#2a5242'}"/>`;
  }).join('')}`,
  VALLEY_W,
);

const LEVEL_W = 4200;
const LEVEL = svg(
  `<defs>${gradient('dusk', '#1d2350', '#e06b7a')}</defs>
  <rect width="${LEVEL_W}" height="${H}" fill="url(#dusk)"/>
  ${Array.from({ length: 30 }, (_, i) => {
    const h = 260 + ((i * 97) % 300);
    return `<rect x="${i * 145}" y="${860 - h}" width="120" height="${h}" fill="#2a2a5c"/>${Array.from(
      { length: 6 },
      (__, n) =>
        `<rect x="${i * 145 + 18 + (n % 2) * 48}" y="${880 - h + n * 40}" width="26" height="20" fill="${(i + n) % 3 ? '#3f3f7d' : '#ffd479'}"/>`,
    ).join('')}`;
  }).join('')}
  <rect y="860" width="${LEVEL_W}" height="220" fill="#141632"/><rect y="860" width="${LEVEL_W}" height="18" fill="#58e0c0"/>
  ${Array.from({ length: 12 }, (_, i) => {
    const x = 500 + i * 310;
    const y = 640 - ((i * 71) % 160);
    return `<rect x="${x}" y="${y}" width="190" height="34" rx="8" fill="#58e0c0"/><circle cx="${x + 95}" cy="${y - 60}" r="26" fill="#ffd479" stroke="#d98e2f" stroke-width="7"/>`;
  }).join('')}`,
  LEVEL_W,
);

const HERO = svg(
  `<rect x="20" y="10" width="110" height="130" rx="26" fill="#ff7b54"/><rect x="60" y="42" width="62" height="34" rx="14" fill="#fff"/><circle cx="104" cy="59" r="10" fill="#141632"/><path d="M40 140v40M108 140v40" stroke="#ff7b54" stroke-width="26" stroke-linecap="round"/>`,
  150,
  200,
);

/** The player's camera: exactly where the stream layout looks for it. */
const CAMERA = svg(
  `<defs><clipPath id="c"><rect x="0" y="0" width="576" height="378"/></clipPath></defs>
  <g clip-path="url(#c)"><rect width="576" height="378" fill="#273150"/><circle cx="90" cy="70" r="150" fill="#7a4fd0" opacity=".55"/>
  <g transform="translate(-60 -20) scale(.4)">${person('#7a3f5c', '#17181b')}
  <path d="M690 470a180 190 0 0 1 345 0" stroke="#17181b" stroke-width="34" fill="none"/><rect x="655" y="440" width="60" height="120" rx="28" fill="#17181b"/><rect x="1010" y="440" width="60" height="120" rx="28" fill="#17181b"/></g></g>
  <rect width="576" height="378" fill="none" stroke="#58e0c0" stroke-width="8"/>`,
  576,
  378,
);

/** A voice, as far as a waveform can tell: phrases, breaths and syllables. */
const VOICE =
  "aevalsrc='0.5*(0.6*sin(2*PI*150*t)+0.3*sin(2*PI*303*t)+0.2*sin(2*PI*610*t))*pow(abs(sin(2*PI*1.9*t)),1.5)*(0.55+0.45*sin(2*PI*0.31*t+1))*gt(mod(t\\,6)\\,0.5)*lt(mod(t\\,6)\\,5.2)':s=48000";
const MUSIC =
  "aevalsrc='0.35*(sin(2*PI*220*t)+0.6*sin(2*PI*277*t)+0.5*sin(2*PI*330*t))*exp(-3*mod(t\\,0.5))+0.35*sin(2*PI*55*t)*exp(-6*mod(t\\,1))':s=48000";
const GAME =
  "aevalsrc='0.25*sin(2*PI*(300+200*floor(mod(t*4\\,5)))*t)*exp(-8*mod(t\\,0.25))+0.3*sin(2*PI*70*t)*exp(-5*mod(t\\,0.5))':s=48000";
const WIND = 'anoisesrc=color=brown:amplitude=0.35:sample_rate=48000';

const VIDEO = ['-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p', '-g', '30'];
const AUDIO = ['-c:a', 'aac', '-b:a', '160k'];

/** The file names the reader sees, which is why they are translated. */
export const MEDIA_NAMES = {
  en: { interview: 'interview.mp4', valley: 'mountains.mp4', game: 'gameplay.mp4', music: 'music.wav' },
  fr: { interview: 'entretien.mp4', valley: 'montagnes.mp4', game: 'partie.mp4', music: 'musique.wav' },
};

/** Make every file in `dir`, unless it is there already. */
export async function makeMedia(browser, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const at = (name) => path.join(dir, name);
  const ffmpeg = (...args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);

  const layers = { ROOM, SPEAKER, MICROPHONE, VALLEY, LEVEL, HERO, CAMERA };
  const page = await browser.newPage();
  for (const [name, source] of Object.entries(layers)) {
    if (fs.existsSync(at(`${name}.png`))) continue;
    const [, width, height] = /width="(\d+)" height="(\d+)"/.exec(source).map(Number);
    await page.setViewportSize({ width, height });
    await page.setContent(`<style>body{margin:0}svg{display:block}</style>${source}`);
    await page.screenshot({ path: at(`${name}.png`), omitBackground: true });
  }
  await page.close();

  const still = (name) => ['-loop', '1', '-framerate', '30', '-i', at(`${name}.png`)];
  const files = {
    'interview.mp4': () => [
      ...still('ROOM'), ...still('SPEAKER'), ...still('MICROPHONE'), '-f', 'lavfi', '-i', VOICE,
      '-filter_complex', "[0][1]overlay=x='10*sin(1.3*t)':y='8+7*sin(2.6*t)'[a];[a][2]overlay",
      '-t', '24', ...VIDEO, ...AUDIO,
    ],
    'valley.mp4': () => [
      ...still('VALLEY'), '-f', 'lavfi', '-i', WIND,
      '-vf', `crop=${W}:${H}:'(iw-ow)*t/12':0`, '-t', '12', ...VIDEO, ...AUDIO,
    ],
    'game.mp4': () => [
      ...still('LEVEL'), ...still('HERO'), ...still('CAMERA'), '-f', 'lavfi', '-i', GAME,
      '-filter_complex',
      `[0]crop=${W}:${H}:'(iw-ow)*t/20':0[l];[l][1]overlay=x='900+40*sin(t)':y='680-230*abs(sin(2.2*t))'[a];[a][2]overlay=0:0`,
      '-t', '20', ...VIDEO, ...AUDIO,
    ],
    'music.wav': () => ['-f', 'lavfi', '-i', MUSIC, '-t', '40', '-c:a', 'pcm_s16le'],
  };
  for (const [name, args] of Object.entries(files)) {
    if (!fs.existsSync(at(name))) ffmpeg(...args(), at(name));
  }
  return {
    interview: at('interview.mp4'),
    valley: at('valley.mp4'),
    game: at('game.mp4'),
    music: at('music.wav'),
  };
}
