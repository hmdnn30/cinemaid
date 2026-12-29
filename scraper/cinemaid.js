#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const readline = require('node:readline');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const BASE_URL = process.env.CINEMAID_BASE || 'https://kuht.52s7g.com';
const HEADER_SECRET = '47Q8tBqO4YqrMHf4';
const BODY_SECRET = 'Zox882LYjEn4Rqpa';
const AES_KEY = Buffer.from('0123456789123456');
const AES_IV = Buffer.from('2015030120123456');
const DEVICE_ID = process.env.CINEMAID_DEVICE_ID || 'a1b2c3d4e5f60718';
const MEDIA_KEY = process.env.CINEMAID_MEDIA_KEY || '00b5f05c40b4f1d91dbc9b3fd8a059ef';

let token = null;
let rl = null;
let rlClosed = false;

function md5Upper(value) {
  return crypto.createHash('md5').update(value).digest('hex').toUpperCase();
}

function headers(curTime) {
  return {
    app_id: 'movieph',
    package_name: 'com.movieph.bj.playvibes',
    version: '40000',
    sys_platform: '2',
    mob_mfr: 'xiaomi',
    mobmodel: 'M2101K7AG',
    sysrelease: '13',
    device_id: DEVICE_ID,
    gaid: '',
    channel_code: 'movieph_1002',
    androidid: '0123456789abcdef',
    cur_time: curTime,
    token: token || '',
    sign: md5Upper(HEADER_SECRET + DEVICE_ID + curTime),
    is_vvv: '0',
    is_language: 'id',
    is_display: 'Asia/Jakarta',
    app_language: 'id',
    en_al: '0',
    'Content-Type': 'application/x-www-form-urlencoded',
  };
}

async function post(path, form = {}, options = {}) {
  const curTime = String(Date.now());
  const payload = { ...form };
  if (options.signed) {
    if (payload.cur_time === undefined) payload.cur_time = curTime;
    payload.sign = md5Upper(BODY_SECRET + DEVICE_ID + String(payload.vod_id) + String(payload.cur_time));
  }
  const response = await fetch(BASE_URL + path, {
    method: 'POST',
    headers: headers(curTime),
    body: new URLSearchParams(payload).toString(),
  });
  const raw = Buffer.from(await response.arrayBuffer()).toString('utf8').trim();
  if (!response.ok) throw new Error(`HTTP ${response.status} ${path}: ${raw.slice(0, 200)}`);
  if (!raw) throw new Error(`Empty response from ${path}`);
  let decoded;
  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', AES_KEY, AES_IV);
    const plain = Buffer.concat([
      decipher.update(Buffer.from(raw, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    decoded = JSON.parse(plain);
  } catch {
    throw new Error(raw.slice(0, 200) || `Invalid response from ${path}`);
  }
  if (Number(decoded.code) !== 10000) {
    throw new Error(`${decoded.message || 'API error'} (${decoded.code})`);
  }
  return decoded.result;
}

async function initSession() {
  const result = await post('/api/public/init', {});
  const value = result && result.user_info && result.user_info.token;
  if (!value) throw new Error('Token tidak ditemukan pada respons init');
  token = value;
  return token;
}

async function ensureToken() {
  if (token) return token;
  return initSession();
}

async function call(path, form = {}, options = {}) {
  await ensureToken();
  try {
    return await post(path, form, options);
  } catch (error) {
    if (/system err-or/i.test(String(error.message))) {
      token = null;
      await ensureToken();
      return post(path, form, options);
    }
    throw error;
  }
}

async function fetchHotSearch() {
  return call('/api/search/hot_search', {});
}

async function fetchSuggest(keyword) {
  return call('/api/search/suggest', { kw: keyword });
}

async function fetchRecommend(page = 1) {
  return call('/api/search/recommend', { pn: String(page) });
}

async function fetchSearchResults(keyword, page = 1) {
  return call('/api/search/result', { kw: keyword, pn: String(page) });
}

async function fetchTypes() {
  return call('/api/type/get_list', {});
}

async function fetchScreen({ typeId = 1, genre = '', year = '', sort = '', page = 1 } = {}) {
  const form = { type_id: String(typeId), pn: String(page) };
  if (genre && genre !== 'Semua') form.type = String(genre);
  if (year && year !== 'Semua') form.year = String(year);
  if (sort) form.sort = String(sort);
  return call('/api/search/screen', form);
}

async function fetchChannels() {
  return call('/api/channel/get_list', {});
}

async function fetchChannelInfo(channelId, page = 1) {
  return call('/api/channel/get_info', {
    channel_id: String(channelId),
    pn: String(page),
  });
}

async function fetchTopics() {
  return call('/api/topic/list', {});
}

async function fetchTopicVideos(topicId, pid, page = 1) {
  const form = { topic_id: String(topicId), pn: String(page) };
  if (pid !== undefined && pid !== null && pid !== '') form.pid = String(pid);
  return call('/api/topic/vod_list', form);
}

async function fetchVodInfo(vodId, audioType) {
  const form = { vod_id: String(vodId), cur_time: String(Date.now()) };
  if (audioType !== undefined && audioType !== null && audioType !== '') {
    form.audio_type = String(audioType);
  }
  return call('/api/vod/info_new', form, { signed: true });
}

function pickId(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.id !== undefined && item.id !== null) return item.id;
  if (item.vod_id !== undefined && item.vod_id !== null) return item.vod_id;
  if (item.data_id !== undefined && item.data_id !== null) return item.data_id;
  return null;
}

function pickTitle(item) {
  if (!item || typeof item !== 'object') return '';
  return item.vod_name || item.name || item.block_name || item.channel_name || '';
}

function videoMeta(item) {
  const meta = [];
  if (item.type_pid === 1) meta.push('Film');
  else if (item.type_pid === 2) meta.push('Serial TV');
  else if (item.type_pid) meta.push(`Tipe ${item.type_pid}`);
  if (item.vod_year) meta.push(String(item.vod_year));
  if (item.vod_total !== undefined && item.vod_total !== null && Number(item.vod_total) > 1) {
    meta.push(`${item.vod_total} eps`);
  }
  if (Number(item.vod_douban_score) > 0) meta.push(`score ${item.vod_douban_score}`);
  if (item.vod_tag) meta.push(String(item.vod_tag).slice(0, 60));
  return meta;
}

function formatVideoLine(item, index) {
  const id = pickId(item);
  const title = pickTitle(item) || '(tanpa judul)';
  const meta = videoMeta(item);
  return `${String(index).padStart(2, ' ')}. [${id === null ? '-' : id}] ${title}${meta.length ? ' | ' + meta.join(' | ') : ''}`;
}

function printVideoList(items) {
  if (!Array.isArray(items) || !items.length) {
    console.log('(tidak ada data)');
    return;
  }
  items.forEach((item, index) => console.log(formatVideoLine(item, index + 1)));
}

function renderDetail(info) {
  const streams = Array.isArray(info.vod_collection) ? info.vod_collection : [];
  const seasons = Array.isArray(info.series_info) ? info.series_info : [];
  const audioOptions = Array.isArray(info.audio_type_option) ? info.audio_type_option : [];
  console.log(`\n== ${info.vod_name || '(tanpa judul)'} ==`);
  console.log(
    `ID: ${info.id ?? '-'} | Tipe: ${info.type_pid === 2 ? 'Serial TV' : info.type_pid === 1 ? 'Film' : '-'} | Tahun: ${info.vod_year || '-'} | Total: ${info.vod_total ?? '-'} | Serial: ${info.vod_serial ?? '-'} | Score: ${info.vod_douban_score ?? '-'}`,
  );
  console.log(
    `Genre: ${info.vod_tag || '-'} | Negara: ${info.production_country || '-'} | Bahasa: ${info.vod_lang || '-'}`,
  );
  console.log(`Sutradara: ${info.vod_director || '-'}`);
  console.log(`Aktor: ${info.vod_actor || '-'}`);
  if (info.vod_blurb) console.log(`Sinopsis: ${String(info.vod_blurb).slice(0, 500)}`);
  console.log(
    `Audio: ${info.audio_type ?? '-'}${audioOptions.length ? ` (${audioOptions.map((o) => `${o.type}:${o.type_name}`).join(', ')})` : ''}`,
  );
  if (seasons.length) {
    console.log(
      `Season: ${seasons.map((season, index) => `${index + 1}) ${season.series} [${season.vod_id}]${season.default ? '*' : ''}`).join(' | ')}`,
    );
  }
  console.log(`Stream (${streams.length}):`);
  streams.forEach((stream, index) => {
    const title = stream.title || stream.collection || index + 1;
    const url = streamPlayUrl(stream);
    console.log(` ${index + 1}. eps ${title} | ${stream.duration || '-'} | ${url}`);
  });
}

function renderTypes(types) {
  if (!Array.isArray(types) || !types.length) {
    console.log('(tidak ada data)');
    return;
  }
  types.forEach((type) => {
    console.log(`[${type.id}] ${type.name}`);
    (type.msg || []).forEach((group) => {
      console.log(`  ${group.name}: ${(group.data || []).join(', ')}`);
    });
  });
}

function renderChannels(channels) {
  if (!Array.isArray(channels) || !channels.length) {
    console.log('(tidak ada data)');
    return;
  }
  channels.forEach((channel, index) => {
    console.log(
      `${String(index + 1).padStart(2, ' ')}. [${channel.id}] ${channel.channel_name} | vod_type_id=${channel.vod_type_id}`,
    );
  });
}

function renderTopics(data) {
  const pids = Array.isArray(data.pid_list) ? data.pid_list : [];
  const topics = Array.isArray(data.topic_list) ? data.topic_list : [];
  if (pids.length) {
    console.log('PID:');
    pids.forEach((pid) => console.log(`  [${pid.pid}] ${pid.name}`));
  }
  if (!topics.length) {
    console.log('(tidak ada topik)');
    return;
  }
  console.log('Topik:');
  topics.forEach((topic) => {
    console.log(`  [${topic.id}] ${topic.name} | weight ${topic.weight}`);
  });
}

function summarizeChannel(modules) {
  const videos = [];
  const seen = new Set();
  const topics = [];
  const banners = [];
  for (const module of modules || []) {
    for (const block of module.block_list || []) {
      const list = Array.isArray(block.vod_list) ? block.vod_list : [];
      if (list.length) {
        for (const video of list) {
          const id = pickId(video);
          if (id === null) continue;
          const key = String(id);
          if (seen.has(key)) continue;
          seen.add(key);
          videos.push({
            ...video,
            module_name: module.module_name,
            block_name: block.block_name,
          });
        }
        continue;
      }
      if (block.jump_type !== undefined && block.jump_type !== null) {
        banners.push({ ...block, module_name: module.module_name });
        continue;
      }
      if (block.topic_id && (block.block_name || block.banner_pic)) {
        topics.push({
          id: block.topic_id,
          name: block.block_name || String(block.topic_id),
          module_name: module.module_name,
        });
      }
    }
  }
  return { videos, topics, banners };
}

function printChannelInfo(channel, modules) {
  console.log(`\nChannel [${channel.id}] ${channel.channel_name}`);
  (modules || []).forEach((module, index) => {
    const blocks = Array.isArray(module.block_list) ? module.block_list : [];
    const videosCount = blocks.reduce(
      (total, block) => total + (Array.isArray(block.vod_list) ? block.vod_list.length : 0),
      0,
    );
    const topicsCount = blocks.filter(
      (block) =>
        block.topic_id &&
        block.jump_type == null &&
        !(Array.isArray(block.vod_list) && block.vod_list.length),
    ).length;
    console.log(
      ` ${String(index + 1).padStart(2, ' ')}. ${module.module_name} | type ${module.type} | modul ${module.module_id} | ${videosCount} video, ${topicsCount} topik`,
    );
  });
  const summary = summarizeChannel(modules);
  if (summary.videos.length) {
    console.log(`\nVideo (${summary.videos.length}):`);
    printVideoList(summary.videos);
  }
  if (summary.topics.length) {
    console.log(`\nTopik (${summary.topics.length}):`);
    summary.topics.forEach((topic, index) => {
      console.log(` t${index + 1}. [${topic.id}] ${topic.name} | ${topic.module_name}`);
    });
  }
  if (summary.banners.length) console.log(`Banner: ${summary.banners.length} item`);
  return summary;
}

function ask(question) {
  if (!rl || rlClosed) return Promise.resolve('');
  return new Promise((resolve) => {
    try {
      rl.question(question, resolve);
    } catch {
      resolve('');
    }
  });
}

async function chooseOption(title, options, { allowEmpty = true, emptyLabel = 'Semua' } = {}) {
  console.log(`\n${title}:`);
  if (allowEmpty) console.log(` 0. ${emptyLabel}`);
  options.forEach((option, index) => {
    console.log(` ${String(index + 1).padStart(2, ' ')}. ${option}`);
  });
  const input = (await ask('Pilih nomor: ')).trim();
  if (allowEmpty && (!input || input === '0')) return null;
  const index = Number(input);
  if (!Number.isInteger(index) || index < 1 || index > options.length) {
    console.log('Pilihan tidak valid.');
    return null;
  }
  return options[index - 1];
}

async function detailView(vodId, initialAudio) {
  let currentId = String(vodId);
  let audio = initialAudio;
  while (true) {
    const info = await fetchVodInfo(currentId, audio);
    renderDetail(info);
    const seasons = Array.isArray(info.series_info) ? info.series_info : [];
    const streams = Array.isArray(info.vod_collection) ? info.vod_collection : [];
    const input = (await ask('Aksi: p<n>/p=URL, l<n>=putar lokal, d<n>=download, s<n>=season, a<n>=audio, b=kembali: '))
      .trim()
      .toLowerCase();
    if (!input || input === 'b') return;
    if (input === 'p' || input === 'pall' || input === 'p all') {
      if (!streams.length) {
        console.log('Tidak ada stream.');
        continue;
      }
      streams.forEach((stream, index) => {
        console.log(
          `${index + 1}. eps ${stream.title || stream.collection || index + 1} => ${streamPlayUrl(stream) || '-'}`,
        );
      });
      continue;
    }
    if (input.startsWith('p')) {
      const index = Number(input.slice(1).trim());
      if (!Number.isInteger(index) || index < 1 || index > streams.length) {
        console.log('Nomor stream tidak valid.');
        continue;
      }
      const stream = streams[index - 1];
      console.log(streamPlayUrl(stream) || 'URL tidak tersedia');
      continue;
    }
    if (input.startsWith('l')) {
      const index = Number(input.slice(1).trim());
      if (!Number.isInteger(index) || index < 1 || index > streams.length) {
        console.log('Nomor stream tidak valid.');
        continue;
      }
      let player;
      try {
        player = await startPlayerServer(streams[index - 1], { info });
      } catch (error) {
        console.log(`Gagal memutar: ${error.message}`);
        continue;
      }
      console.log(`Player: ${player.url}`);
      console.log(`Stream: ${player.title}`);
      console.log('Tekan Enter untuk menghentikan server.');
      await ask('');
      await player.close();
      console.log('Server dihentikan.');
      continue;
    }
    if (input.startsWith('d')) {
      const index = Number(input.slice(1).trim());
      if (!Number.isInteger(index) || index < 1 || index > streams.length) {
        console.log('Nomor stream tidak valid.');
        continue;
      }
      try {
        await downloadStream(streams[index - 1], { info, vodId: currentId });
      } catch (error) {
        console.log(`Gagal download: ${error.message}`);
      }
      continue;
    }
    if (input.startsWith('s')) {
      const index = Number(input.slice(1).trim());
      if (!Number.isInteger(index) || index < 1 || index > seasons.length) {
        console.log('Nomor season tidak valid.');
        continue;
      }
      const season = seasons[index - 1];
      if (!season || season.vod_id === undefined || season.vod_id === null) {
        console.log('Season tidak memiliki vod_id.');
        continue;
      }
      currentId = String(season.vod_id);
      continue;
    }
    if (input.startsWith('a')) {
      const value = input.slice(1).trim();
      if (!value) {
        console.log('Contoh: a1');
        continue;
      }
      audio = value;
      continue;
    }
    console.log('Perintah tidak dikenal.');
  }
}

async function browseVideos({ title, loader, page = 1, emptyMessage = 'Tidak ada hasil.' }) {
  let currentPage = Math.max(1, Number(page) || 1);
  while (true) {
    const items = await loader(currentPage);
    const list = Array.isArray(items) ? items : [];
    console.log(`\n== ${title} | halaman ${currentPage} ==`);
    if (!list.length) console.log(emptyMessage);
    else printVideoList(list);
    const input = (await ask('Masukkan nomor, n=lanjut, p=mundur, b=kembali: '))
      .trim()
      .toLowerCase();
    if (!input || input === 'b') return;
    if (input === 'n') {
      currentPage += 1;
      continue;
    }
    if (input === 'p') {
      currentPage = Math.max(1, currentPage - 1);
      continue;
    }
    const index = Number(input);
    if (!Number.isInteger(index) || index < 1 || index > list.length) {
      console.log('Pilihan tidak valid.');
      continue;
    }
    const id = pickId(list[index - 1]);
    if (id === null) {
      console.log('Item tidak memiliki ID.');
      continue;
    }
    await detailView(id);
  }
}

async function interactiveCategory() {
  const types = await fetchTypes();
  if (!Array.isArray(types) || !types.length) {
    console.log('Kategori tidak tersedia.');
    return;
  }
  console.log('\nKategori:');
  types.forEach((type, index) => {
    console.log(` ${String(index + 1).padStart(2, ' ')}. [${type.id}] ${type.name}`);
  });
  const typeInput = Number((await ask('Pilih kategori: ')).trim());
  if (!Number.isInteger(typeInput) || typeInput < 1 || typeInput > types.length) {
    console.log('Pilihan tidak valid.');
    return;
  }
  const type = types[typeInput - 1];
  const groups = {};
  (type.msg || []).forEach((group) => {
    groups[group.name] = Array.isArray(group.data) ? group.data : [];
  });
  const genres = (groups.type || []).filter((value) => value !== 'Semua');
  const years = (groups.year || []).filter((value) => value !== 'Semua');
  const sorts = groups.sort || [];
  const genre = await chooseOption('Genre', genres, { allowEmpty: true, emptyLabel: 'Semua' });
  const year = await chooseOption('Tahun', years, { allowEmpty: true, emptyLabel: 'Semua' });
  const sort = await chooseOption('Urutkan', sorts, { allowEmpty: true, emptyLabel: 'Default' });
  const title = `${type.name}${genre ? ` | ${genre}` : ''}${year ? ` | ${year}` : ''}${sort ? ` | ${sort}` : ''}`;
  await browseVideos({
    title,
    loader: (page) => fetchScreen({ typeId: type.id, genre, year, sort: sort || '', page }),
  });
}

async function interactiveChannels() {
  const channels = await fetchChannels();
  if (!Array.isArray(channels) || !channels.length) {
    console.log('Channel tidak tersedia.');
    return;
  }
  console.log('\nChannel:');
  renderChannels(channels);
  const channelInput = Number((await ask('Pilih channel: ')).trim());
  if (!Number.isInteger(channelInput) || channelInput < 1 || channelInput > channels.length) {
    console.log('Pilihan tidak valid.');
    return;
  }
  const channel = channels[channelInput - 1];
  const modules = await fetchChannelInfo(channel.id, 1);
  const summary = printChannelInfo(channel, modules);
  if (!summary.videos.length && !summary.topics.length) return;
  while (true) {
    const input = (await ask('Pilih nomor video, t<n> topik, b=kembali: '))
      .trim()
      .toLowerCase();
    if (!input || input === 'b') return;
    if (input.startsWith('t')) {
      const topicIndex = Number(input.slice(1).trim());
      const topic = summary.topics[topicIndex - 1];
      if (!topic) {
        console.log('Nomor topik tidak valid.');
        continue;
      }
      await browseVideos({
        title: `Topik ${topic.name} [${topic.id}]`,
        loader: async (page) => {
          const data = await fetchTopicVideos(topic.id, 0, page);
          return Array.isArray(data.vod_list) ? data.vod_list : [];
        },
      });
      continue;
    }
    const videoIndex = Number(input);
    const video = summary.videos[videoIndex - 1];
    if (!video) {
      console.log('Nomor video tidak valid.');
      continue;
    }
    await detailView(pickId(video));
  }
}

async function interactiveTopics() {
  const data = await fetchTopics();
  const pids = Array.isArray(data.pid_list) ? data.pid_list : [];
  const topics = Array.isArray(data.topic_list) ? data.topic_list : [];
  if (!topics.length) {
    console.log('Topik tidak tersedia.');
    return;
  }
  let pid = 0;
  if (pids.length) {
    const pidLabel = await chooseOption(
      'PID',
      pids.map((item) => `[${item.pid}] ${item.name}`),
      { allowEmpty: true, emptyLabel: 'Semua (0)' },
    );
    if (pidLabel) {
      const match = /^\[(\d+)\]/.exec(pidLabel);
      if (match) pid = Number(match[1]);
    }
  }
  console.log('\nTopik:');
  topics.forEach((topic, index) => {
    console.log(` ${String(index + 1).padStart(2, ' ')}. [${topic.id}] ${topic.name}`);
  });
  const topicInput = Number((await ask('Pilih topik: ')).trim());
  if (!Number.isInteger(topicInput) || topicInput < 1 || topicInput > topics.length) {
    console.log('Pilihan tidak valid.');
    return;
  }
  const topic = topics[topicInput - 1];
  await browseVideos({
    title: `Topik ${topic.name} [${topic.id}] | pid ${pid}`,
    loader: async (page) => {
      const result = await fetchTopicVideos(topic.id, pid, page);
      return Array.isArray(result.vod_list) ? result.vod_list : [];
    },
  });
}

async function interactiveDetail() {
  const id = (await ask('Masukkan ID film/serial: ')).trim();
  if (!id) return;
  await detailView(id);
}

async function interactivePlain() {
  await ensureToken();
  if (!rl) {
    rlClosed = false;
    rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.on('close', () => {
      rlClosed = true;
    });
    rl.on('SIGINT', () => {
      console.log();
      rl.close();
      process.exit(0);
    });
  }
  while (true) {
    console.log('\n=== CineMaID ===');
    console.log('1. Cari');
    console.log('2. Hot search');
    console.log('3. Rekomendasi / terkait');
    console.log('4. Kategori / filter');
    console.log('5. Channel');
    console.log('6. Topik');
    console.log('7. Detail & stream');
    console.log('0. Keluar');
    const choice = (await ask('Pilih menu: ')).trim().toLowerCase();
    if (rlClosed || choice === '0' || choice === 'q') break;
    try {
      if (choice === '1') {
        const query = (await ask('Kata kunci: ')).trim();
        if (!query) continue;
        await browseVideos({
          title: `Cari: ${query}`,
          loader: (page) => fetchSearchResults(query, page),
        });
      } else if (choice === '2') {
        await browseVideos({
          title: 'Hot search',
          loader: (page) => (page === 1 ? fetchHotSearch() : Promise.resolve([])),
        });
      } else if (choice === '3') {
        await browseVideos({
          title: 'Rekomendasi / terkait',
          loader: (page) => fetchRecommend(page),
        });
      } else if (choice === '4') {
        await interactiveCategory();
      } else if (choice === '5') {
        await interactiveChannels();
      } else if (choice === '6') {
        await interactiveTopics();
      } else if (choice === '7') {
        await interactiveDetail();
      } else {
        console.log('Pilihan tidak dikenal.');
      }
    } catch (error) {
      console.log(`Error: ${error.message}`);
    }
  }
  if (rl) {
    rl.close();
    rl = null;
  }
}

const TUI_SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

const TUI = {
  reset: '\x1b[0m',
  base: '\x1b[48;5;234m\x1b[38;5;253m',
  text: '\x1b[38;5;253m',
  bold: '\x1b[1m',
  dim: '\x1b[38;5;245m',
  faint: '\x1b[38;5;240m',
  accent: '\x1b[38;5;80m',
  accentBold: '\x1b[1m\x1b[38;5;80m',
  green: '\x1b[38;5;114m',
  amber: '\x1b[38;5;215m',
  red: '\x1b[38;5;203m',
  box: '\x1b[38;5;240m',
  selected: '\x1b[48;5;30m\x1b[38;5;255m\x1b[1m',
  cursor: '\x1b[48;5;255m\x1b[38;5;234m',
};

class TuiAbort extends Error {
  constructor() {
    super('Dihentikan');
    this.name = 'TuiAbort';
  }
}

function ansiPaint(value, ...styles) {
  return `${styles.join('')}${value}${TUI.reset}${TUI.base}`;
}

function stripAnsi(value) {
  return String(value ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
}

function isZeroWidthCodePoint(cp) {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    cp === 0x200d
  );
}

function isWideCodePoint(cp) {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1f64f) ||
      (cp >= 0x1f900 && cp <= 0x1f9ff) ||
      (cp >= 0x1fa70 && cp <= 0x1faff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  );
}

function charWidth(char) {
  const cp = char.codePointAt(0);
  if (!cp) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (isZeroWidthCodePoint(cp)) return 0;
  return isWideCodePoint(cp) ? 2 : 1;
}

function displayWidth(value) {
  let width = 0;
  for (const char of stripAnsi(value)) width += charWidth(char);
  return width;
}

function clipPlain(value, maxWidth) {
  const text = String(value ?? '');
  const limit = Math.floor(maxWidth);
  if (limit <= 0) return '';
  if (displayWidth(text) <= limit) return text;
  const budget = Math.max(0, limit - 1);
  let out = '';
  let width = 0;
  for (const char of text) {
    const size = charWidth(char);
    if (width + size > budget) break;
    out += char;
    width += size;
  }
  return `${out}…`;
}

function clipAnsi(value, maxWidth) {
  const text = String(value ?? '');
  const limit = Math.floor(maxWidth);
  if (limit <= 0) return '';
  if (displayWidth(text) <= limit) return text;
  const budget = Math.max(0, limit - 1);
  const tokens = text.split(/(\x1b\[[0-?]*[ -/]*[@-~])/);
  let out = '';
  let width = 0;
  let truncated = false;
  for (const token of tokens) {
    if (!token) continue;
    if (token.startsWith('\x1b[')) {
      out += token;
      continue;
    }
    for (const char of token) {
      const size = charWidth(char);
      if (width + size > budget) {
        truncated = true;
        break;
      }
      out += char;
      width += size;
    }
    if (truncated) break;
  }
  return `${out}…${TUI.reset}${TUI.base}`;
}

function wrapPlain(value, width) {
  const limit = Math.max(1, Math.floor(width));
  const lines = [];
  for (const paragraph of String(value ?? '').replace(/\r/g, '').split('\n')) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }
    let current = '';
    let currentWidth = 0;
    for (const word of words) {
      const wordWidth = displayWidth(word);
      if (current && currentWidth + 1 + wordWidth <= limit) {
        current += ` ${word}`;
        currentWidth += 1 + wordWidth;
        continue;
      }
      if (current) {
        lines.push(current);
        current = '';
        currentWidth = 0;
      }
      if (wordWidth <= limit) {
        current = word;
        currentWidth = wordWidth;
        continue;
      }
      for (const char of word) {
        const size = charWidth(char);
        if (current && currentWidth + size > limit) {
          lines.push(current);
          current = '';
          currentWidth = 0;
        }
        current += char;
        currentWidth += size;
      }
    }
    if (current) lines.push(current);
  }
  return lines.length ? lines : [''];
}

function wrapText(value, width, maxLines) {
  const lines = wrapPlain(value, width);
  if (!maxLines || lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const last = kept[maxLines - 1] || '';
  kept[maxLines - 1] = last ? `${clipPlain(last, Math.max(1, width - 1))}…` : '…';
  return kept;
}

function appWidth(cols) {
  return Math.max(1, Math.min(Math.floor(cols), 112));
}

function buildHints(hints, width) {
  let out = '';
  let used = 0;
  for (const hint of hints || []) {
    const key = String(hint[0] ?? '');
    const label = String(hint[1] ?? '');
    const keyWidth = displayWidth(key);
    const labelWidth = displayWidth(label);
    const partWidth = keyWidth + (label ? 1 + labelWidth : 0);
    const separatorWidth = used ? 3 : 0;
    if (used + separatorWidth + partWidth > width) {
      if (!used && width > 0) {
        const room = Math.max(0, width - keyWidth - 1);
        out += ansiPaint(key, TUI.accentBold) + (label ? ` ${ansiPaint(clipPlain(label, room), TUI.dim)}` : '');
      }
      break;
    }
    if (used) out += ansiPaint(' · ', TUI.faint);
    out += ansiPaint(key, TUI.accentBold);
    if (label) out += ` ${ansiPaint(label, TUI.dim)}`;
    used += separatorWidth + partWidth;
  }
  return out;
}

function boxed({ width, height, title = '', right = '', lines = [], align = 'left' }) {
  const boxWidth = Math.max(8, Math.floor(width));
  const contentWidth = Math.max(1, boxWidth - 4);
  const contentRows = height !== undefined ? Math.max(0, Math.max(2, Math.floor(height)) - 2) : lines.length;
  const content = [];
  for (let index = 0; index < contentRows; index += 1) {
    let line = index < lines.length ? clipAnsi(lines[index], contentWidth) : '';
    if (align === 'center' && line) {
      const gap = Math.max(0, Math.floor((contentWidth - displayWidth(line)) / 2));
      line = ' '.repeat(gap) + line;
    }
    content.push(line);
  }
  const segmentWidth = boxWidth - 2;
  let rightText = right ? clipPlain(right, Math.max(0, Math.min(displayWidth(right), Math.floor(segmentWidth / 3)))) : '';
  let titleText = title ? clipPlain(title, Math.max(0, segmentWidth - (rightText ? displayWidth(rightText) + 7 : 5))) : '';
  let fillWidth = segmentWidth - (titleText ? 3 + displayWidth(titleText) : 0) - (rightText ? 3 + displayWidth(rightText) : 0);
  if (fillWidth < 0) {
    rightText = '';
    titleText = title ? clipPlain(title, Math.max(0, segmentWidth - 4)) : '';
    fillWidth = Math.max(0, segmentWidth - (titleText ? 3 + displayWidth(titleText) : 0));
  }
  let top = ansiPaint('╭', TUI.box);
  if (titleText) {
    top += ansiPaint('─ ', TUI.box) + ansiPaint(titleText, TUI.accentBold) + ansiPaint(' ', TUI.box);
  }
  top += ansiPaint('─'.repeat(Math.max(0, fillWidth)), TUI.box);
  if (rightText) top += ansiPaint(` ${rightText} ─`, TUI.dim);
  top += ansiPaint('╮', TUI.box);
  const bottom = ansiPaint(`╰${'─'.repeat(segmentWidth)}╯`, TUI.box);
  const output = [top];
  for (const line of content) {
    const pad = Math.max(0, contentWidth - displayWidth(line));
    output.push(ansiPaint('│', TUI.box) + ' ' + line + ' '.repeat(pad) + ' ' + ansiPaint('│', TUI.box));
  }
  output.push(bottom);
  return output;
}

function centerVertically(lines, height) {
  const top = Math.max(0, Math.floor((height - lines.length) / 2));
  return [...Array(top).fill(''), ...lines];
}

function renderScreen({ cols, rows, context = '', right = '', hints = [], body = [] }) {
  const safeCols = Math.max(1, Math.floor(cols));
  const safeRows = Math.max(4, Math.floor(rows));
  const width = appWidth(safeCols);
  const side = Math.max(0, Math.floor((safeCols - width) / 2));
  const prefix = ' '.repeat(side);
  const lines = new Array(safeRows).fill('');
  const brand = '● CineMaID';
  const rightText = right ? clipPlain(right, Math.max(0, Math.min(displayWidth(right), Math.floor(width / 3)))) : '';
  const sep = '  ›  ';
  const contextBudget = width - displayWidth(brand) - (rightText ? displayWidth(rightText) + 2 : 0) - displayWidth(sep);
  const contextText = context ? clipPlain(context, Math.max(0, contextBudget)) : '';
  let header = ansiPaint(brand, TUI.accentBold);
  if (contextText) header += ansiPaint(sep + contextText, TUI.dim);
  const leftWidth = displayWidth(brand) + (contextText ? displayWidth(sep) + displayWidth(contextText) : 0);
  header += ' '.repeat(Math.max(0, width - leftWidth - displayWidth(rightText)));
  if (rightText) header += ansiPaint(rightText, TUI.dim);
  lines[0] = prefix + header;
  lines[1] = prefix + ansiPaint('─'.repeat(width), TUI.box);
  const bodyHeight = Math.max(0, safeRows - 4);
  for (let index = 0; index < bodyHeight; index += 1) {
    const content = index < body.length && body[index] ? clipAnsi(body[index], width) : '';
    lines[2 + index] = content ? prefix + content : '';
  }
  lines[safeRows - 2] = prefix + ansiPaint('─'.repeat(width), TUI.box);
  lines[safeRows - 1] = prefix + buildHints(hints, width);
  return lines;
}

function normalizeTuiKey(str, key) {
  const sequence = key && key.sequence !== undefined ? key.sequence : typeof str === 'string' ? str : '';
  let name = key && key.name !== undefined ? key.name : sequence;
  if (key && key.ctrl && name === 'c') name = 'ctrl-c';
  else if (name === 'return' || name === 'enter') name = 'enter';
  else if (name === 'escape') name = 'escape';
  return {
    name,
    str: sequence,
    ctrl: Boolean(key && key.ctrl),
    meta: Boolean(key && key.meta),
    shift: Boolean(key && key.shift),
  };
}

function tuiKeyToken(key) {
  if (!key || key.ctrl || key.meta) return '';
  return key.name.length === 1 ? key.name.toLowerCase() : key.name;
}

function renderListRow(item, index, innerWidth, selected) {
  const number = item.number !== undefined ? String(item.number) : String(index + 1);
  const marker = selected ? '▸ ' : '  ';
  const prefix = `${number.padStart(2, ' ')}  `;
  const fixedWidth = 6;
  const metaSource = item.meta ? String(item.meta) : '';
  let meta = '';
  if (metaSource) {
    const available = Math.max(0, innerWidth - fixedWidth);
    const cap = Math.max(0, Math.min(displayWidth(metaSource), Math.floor(available * 0.38)));
    if (cap >= 3) meta = clipPlain(metaSource, Math.min(cap, Math.max(0, available - 6)));
  }
  const labelWidth = Math.max(1, innerWidth - fixedWidth - (meta ? displayWidth(meta) + 2 : 0));
  const label = clipPlain(item.label ?? '', labelWidth);
  if (selected) {
    const left = marker + prefix + label;
    const gap = Math.max(0, innerWidth - displayWidth(left) - displayWidth(meta));
    const row = left + ' '.repeat(gap) + meta;
    return ansiPaint(row + ' '.repeat(Math.max(0, innerWidth - displayWidth(row))), TUI.selected);
  }
  let out = ansiPaint(marker, TUI.accent) + ansiPaint(prefix, TUI.dim) + ansiPaint(label, TUI.text);
  if (meta) {
    const gap = Math.max(1, innerWidth - fixedWidth - displayWidth(label) - displayWidth(meta));
    out += ' '.repeat(gap) + ansiPaint(meta, TUI.dim);
  }
  return out;
}

function renderBusyScreen({ cols, rows, context, title, label, frame }) {
  const width = Math.min(appWidth(cols), 64);
  const innerWidth = Math.max(1, width - 4);
  const spinner = TUI_SPINNER[frame % TUI_SPINNER.length];
  const labelLine =
    ansiPaint(spinner, TUI.accentBold) + ' ' + ansiPaint(clipPlain(label, Math.max(0, innerWidth - 2)), TUI.text);
  const box = boxed({
    width,
    height: 5,
    title: title || 'Memuat',
    lines: ['', labelLine, ''],
    align: 'center',
  });
  return renderScreen({
    cols,
    rows,
    context: context || 'Memuat',
    hints: [['Ctrl+C', 'batalkan']],
    body: centerVertically(box, Math.max(0, rows - 4)),
  });
}

function renderDownloadScreen({ cols, rows, context, title, subtitle, state, frame, startedAt }) {
  const width = Math.min(appWidth(cols), 70);
  const innerWidth = Math.max(1, width - 4);
  const barWidth = Math.max(8, Math.min(36, innerWidth - 10));
  const percent = Number.isFinite(state.percent) ? Math.max(0, Math.min(100, state.percent)) : null;
  const spinner = TUI_SPINNER[frame % TUI_SPINNER.length];
  const lines = [];
  lines.push(
    ansiPaint(spinner, TUI.accentBold) +
      ' ' +
      ansiPaint(clipPlain(subtitle || title, Math.max(0, innerWidth - 2)), TUI.text),
  );
  lines.push('');
  if (percent !== null) {
    const filled = Math.round((percent / 100) * barWidth);
    const bar =
      ansiPaint('█'.repeat(filled), TUI.accent) +
      ansiPaint('░'.repeat(Math.max(0, barWidth - filled)), TUI.box);
    lines.push(bar + ' ' + ansiPaint(`${String(percent).padStart(3, ' ')}%`, TUI.bold));
    lines.push('');
  } else {
    lines.push(ansiPaint('Menghitung ukuran...', TUI.dim));
    lines.push('');
  }
  const status =
    state.type === 'hls'
      ? `${state.completed}/${state.segments || '?'} segmen`
      : state.type === 'mp4'
        ? 'MP4'
        : 'Menyiapkan...';
  lines.push(ansiPaint(status, TUI.dim));
  const elapsed = Math.max(0.1, (Date.now() - startedAt) / 1000);
  const stats = [];
  if (state.bytes > 0) {
    stats.push(state.total ? `${formatBytes(state.bytes)} / ${formatBytes(state.total)}` : formatBytes(state.bytes));
  } else if (state.total > 0) {
    stats.push(`0 B / ${formatBytes(state.total)}`);
  }
  if (state.bytes > 0) stats.push(`${formatBytes(state.bytes / elapsed)}/s`);
  lines.push(ansiPaint(clipPlain(stats.join('  ·  ') || 'Menyiapkan...', innerWidth), TUI.dim));
  if (state.dest) {
    lines.push('');
    lines.push(ansiPaint(clipPlain(path.basename(state.dest), innerWidth), TUI.faint));
  }
  const box = boxed({ width, title, lines, align: 'center' });
  return renderScreen({
    cols,
    rows,
    context: context || 'Unduh',
    right: percent !== null ? `${percent}%` : '',
    hints: [['Ctrl+C', 'batalkan']],
    body: centerVertically(box, Math.max(0, rows - 4)),
  });
}

function renderInputValue(value, cursor, maxWidth, placeholder) {
  const chars = Array.from(value);
  const limit = Math.max(1, maxWidth);
  if (!chars.length) {
    const cell = ansiPaint(' ', TUI.cursor);
    if (!placeholder) return cell;
    const shown = clipPlain(placeholder, Math.max(0, limit - 1));
    return cell + (shown ? ansiPaint(shown, TUI.faint) : '');
  }
  const cursorWidth = cursor < chars.length ? charWidth(chars[cursor]) : 1;
  let start = cursor;
  let leftWidth = 0;
  while (start > 0) {
    const nextWidth = charWidth(chars[start - 1]);
    const needed = leftWidth + nextWidth + cursorWidth + (start - 1 > 0 ? 1 : 0);
    if (needed > limit) break;
    leftWidth += nextWidth;
    start -= 1;
  }
  let out = '';
  let used = 0;
  if (start > 0) {
    out += ansiPaint('…', TUI.faint);
    used += 1;
  }
  for (let index = start; index < chars.length; index += 1) {
    const char = chars[index];
    const size = charWidth(char);
    if (used + size > limit) break;
    out += index === cursor ? ansiPaint(char, TUI.cursor) : ansiPaint(char, TUI.text);
    used += size;
  }
  if (cursor === chars.length && used + 1 <= limit) out += ansiPaint(' ', TUI.cursor);
  return out;
}

class TuiSession {
  constructor() {
    this.started = false;
    this.aborted = false;
    this.raw = false;
    this.renderFn = null;
    this.onKey = null;
    this.pendingAbort = null;
    this.handleKeypress = (str, key) => {
      if (!this.started) return;
      const normalized = normalizeTuiKey(str, key);
      if (normalized.name === 'ctrl-c') {
        this.abort();
        return;
      }
      if (!this.aborted && this.onKey) this.onKey(normalized);
    };
    this.handleResize = () => this.draw();
    this.handleSignal = () => {
      this.close();
      process.exit(0);
    };
  }

  start() {
    if (this.started) return;
    this.started = true;
    process.stdin.setEncoding('utf8');
    readline.emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
      this.raw = true;
    }
    process.stdin.resume();
    process.stdin.on('keypress', this.handleKeypress);
    process.stdout.on('resize', this.handleResize);
    process.on('SIGINT', this.handleSignal);
    process.on('SIGTERM', this.handleSignal);
    process.stdout.write(`\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H${TUI.reset}${TUI.base}`);
    this.draw();
  }

  close() {
    if (!this.started) return;
    this.started = false;
    process.stdin.off('keypress', this.handleKeypress);
    process.stdout.off('resize', this.handleResize);
    process.off('SIGINT', this.handleSignal);
    process.off('SIGTERM', this.handleSignal);
    if (this.raw) {
      try {
        process.stdin.setRawMode(false);
      } catch {}
      this.raw = false;
    }
    process.stdin.pause();
    process.stdout.write(`${TUI.reset}\x1b[?25h\x1b[?1049l`);
  }

  setRender(render) {
    this.renderFn = render;
  }

  draw() {
    if (!this.started) return;
    const cols = Math.max(1, Number(process.stdout.columns) || 80);
    const rows = Math.max(4, Number(process.stdout.rows) || 24);
    let lines = [];
    try {
      lines = (this.renderFn && this.renderFn(cols, rows)) || [];
    } catch (error) {
      lines = [ansiPaint(clipPlain(`Render error: ${error.message}`, cols), TUI.red)];
    }
    let out = `\x1b[?25l\x1b[H${TUI.reset}${TUI.base}`;
    for (let index = 0; index < rows; index += 1) {
      let line = lines[index] || '';
      if (displayWidth(line) > cols) line = clipAnsi(line, cols);
      out += line + ' '.repeat(Math.max(0, cols - displayWidth(line))) + TUI.reset + '\x1b[K';
      if (index < rows - 1) out += '\r\n';
    }
    process.stdout.write(out);
  }

  abort() {
    if (this.aborted) return;
    this.aborted = true;
    const pending = this.pendingAbort;
    this.pendingAbort = null;
    this.onKey = null;
    if (pending) {
      pending();
      return;
    }
    this.close();
    process.exit(0);
  }

  interact(render, onKey) {
    if (this.aborted) return Promise.reject(new TuiAbort());
    this.setRender(render);
    this.draw();
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        if (this.onKey === keyHandler) this.onKey = null;
        if (this.pendingAbort === abortHandler) this.pendingAbort = null;
        if (error) reject(error);
        else resolve(value);
      };
      const abortHandler = () => finish(new TuiAbort());
      const keyHandler = (key) => {
        let outcome;
        try {
          outcome = onKey(key);
        } catch (error) {
          finish(error);
          return;
        }
        if (outcome && outcome.done) finish(null, outcome.value);
        else this.draw();
      };
      this.onKey = keyHandler;
      this.pendingAbort = abortHandler;
    });
  }

  async loading(label, task, options = {}) {
    if (this.aborted) throw new TuiAbort();
    let frame = 0;
    this.setRender((cols, rows) =>
      renderBusyScreen({
        cols,
        rows,
        context: options.context || 'Memuat',
        title: options.title || 'Memuat',
        label,
        frame,
      }),
    );
    this.draw();
    const timer = setInterval(() => {
      frame += 1;
      if (!this.aborted) this.draw();
    }, 100);
    try {
      const result = await task();
      if (this.aborted) throw new TuiAbort();
      return result;
    } finally {
      clearInterval(timer);
    }
  }

  async progress(options) {
    if (this.aborted) throw new TuiAbort();
    const controller = new AbortController();
    const startedAt = Date.now();
    let frame = 0;
    let state = {
      type: null,
      dest: '',
      bytes: 0,
      total: 0,
      percent: null,
      completed: 0,
      segments: 0,
    };
    this.setRender((cols, rows) =>
      renderDownloadScreen({
        cols,
        rows,
        context: options.context || 'Unduh',
        title: options.title || 'Mengunduh',
        subtitle: options.subtitle || '',
        state,
        frame,
        startedAt,
      }),
    );
    this.draw();
    const timer = setInterval(() => {
      frame += 1;
      if (!this.aborted) this.draw();
    }, 120);
    let abortReject;
    const aborted = new Promise((_, reject) => {
      abortReject = reject;
    });
    const abortHandler = () => {
      if (this.pendingAbort === abortHandler) this.pendingAbort = null;
      abortReject(new TuiAbort());
      controller.abort();
    };
    this.pendingAbort = abortHandler;
    try {
      const taskPromise = Promise.resolve().then(() =>
        options.task((patch) => {
          state = { ...state, ...patch };
          frame += 1;
          if (!this.aborted) this.draw();
        }, controller.signal),
      );
      taskPromise.catch(() => {});
      const result = await Promise.race([taskPromise, aborted]);
      if (this.aborted) throw new TuiAbort();
      return result;
    } finally {
      clearInterval(timer);
      if (this.pendingAbort === abortHandler) this.pendingAbort = null;
    }
  }
}

function selectTui(session, config) {
  const items = Array.isArray(config.items) ? config.items : [];
  const shortcuts = new Map();
  items.forEach((item, index) => {
    if (item && item.shortcut !== undefined && item.shortcut !== null) {
      shortcuts.set(String(item.shortcut).toLowerCase(), index);
    }
  });
  const extraKeys = config.extraKeys || {};
  const emptyMessage = config.emptyMessage || 'Tidak ada data.';
  let index = Number.isInteger(config.initialIndex)
    ? Math.min(Math.max(0, config.initialIndex), Math.max(0, items.length - 1))
    : 0;
  let offset = 0;
  return session.interact(
    (cols, rows) => {
      const width = appWidth(cols);
      const hasSubtitle = Boolean(config.subtitle);
      const bodyHeight = Math.max(3, rows - 4 - (hasSubtitle ? 1 : 0));
      const visible = Math.max(1, bodyHeight - 2);
      if (index < offset) offset = index;
      if (index >= offset + visible) offset = index - visible + 1;
      offset = Math.max(0, Math.min(offset, Math.max(0, items.length - visible)));
      const contentWidth = Math.max(1, width - 4);
      let contentLines;
      if (!items.length) {
        contentLines = [ansiPaint(clipPlain(emptyMessage, contentWidth), TUI.dim)];
      } else {
        contentLines = [];
        for (let row = 0; row < visible; row += 1) {
          const itemIndex = offset + row;
          if (itemIndex >= items.length) break;
          contentLines.push(renderListRow(items[itemIndex], itemIndex, contentWidth, itemIndex === index));
        }
      }
      const box = boxed({
        width,
        height: bodyHeight,
        title: config.boxTitle || 'Daftar',
        right: items.length ? `${index + 1}/${items.length}` : '',
        lines: contentLines,
        align: items.length ? 'left' : 'center',
      });
      const body = [];
      if (hasSubtitle) body.push(ansiPaint(clipPlain(config.subtitle, width), TUI.dim));
      body.push(...box);
      return renderScreen({
        cols,
        rows,
        context: config.context || '',
        right: config.right || '',
        hints: config.hints || [['↑↓', 'pilih'], ['Enter', 'buka'], ['Esc', 'kembali']],
        body,
      });
    },
    (key) => {
      const token = tuiKeyToken(key);
      if (key.name === 'up' || token === 'k') {
        if (index > 0) index -= 1;
        return undefined;
      }
      if (key.name === 'down' || token === 'j') {
        if (index < items.length - 1) index += 1;
        return undefined;
      }
      if (key.name === 'pageup') {
        index = Math.max(0, index - 10);
        return undefined;
      }
      if (key.name === 'pagedown') {
        index = Math.min(Math.max(0, items.length - 1), index + 10);
        return undefined;
      }
      if (key.name === 'home') {
        index = 0;
        return undefined;
      }
      if (key.name === 'end') {
        index = Math.max(0, items.length - 1);
        return undefined;
      }
      if (key.name === 'enter') {
        if (!items.length) return undefined;
        return { done: true, value: { kind: 'item', item: items[index], index } };
      }
      if (key.name === 'escape') return { done: true, value: { kind: 'cancel' } };
      if (token && shortcuts.has(token)) {
        const target = shortcuts.get(token);
        index = target;
        return { done: true, value: { kind: 'item', item: items[target], index: target } };
      }
      if (token && Object.prototype.hasOwnProperty.call(extraKeys, token)) {
        return { done: true, value: { kind: 'key', key: extraKeys[token] } };
      }
      return undefined;
    },
  );
}

function promptTui(session, config) {
  let value = String(config.initial ?? '');
  let cursor = Array.from(value).length;
  let error = '';
  const done = (result) => ({ done: true, value: result });
  return session.interact(
    (cols, rows) => {
      const width = Math.min(appWidth(cols), 72);
      const contentWidth = Math.max(1, width - 4);
      const lines = [];
      if (config.message) {
        const messageLines = wrapText(config.message, contentWidth, 2);
        for (const line of messageLines) lines.push(line ? ansiPaint(line, TUI.dim) : '');
        lines.push('');
      }
      const input = renderInputValue(value, cursor, Math.max(1, contentWidth - 2), config.placeholder || '');
      lines.push(ansiPaint('› ', TUI.accentBold) + input);
      if (error) {
        lines.push('');
        for (const line of wrapPlain(error, contentWidth)) {
          lines.push(line ? ansiPaint(line, TUI.red) : '');
        }
      }
      const box = boxed({ width, title: config.title || 'Input', lines, align: 'left' });
      return renderScreen({
        cols,
        rows,
        context: config.context || 'Input',
        right: config.right || '',
        hints: config.hints || [['Enter', 'lanjut'], ['Esc', 'batal'], ['Ctrl+U', 'hapus']],
        body: centerVertically(box, Math.max(0, rows - 4)),
      });
    },
    (key) => {
      const keyName = key.name;
      if (keyName === 'escape') return done(null);
      if (keyName === 'enter') {
        const trimmed = value.trim();
        if (!config.allowEmpty && !trimmed) {
          error = config.emptyMessage || 'Nilai tidak boleh kosong.';
          return undefined;
        }
        if (typeof config.validate === 'function') {
          const problem = config.validate(trimmed);
          if (problem) {
            error = String(problem);
            return undefined;
          }
        }
        return done(trimmed);
      }
      const chars = Array.from(value);
      let changed = false;
      if (keyName === 'left') {
        cursor = Math.max(0, cursor - 1);
      } else if (keyName === 'right') {
        cursor = Math.min(chars.length, cursor + 1);
      } else if (keyName === 'home') {
        cursor = 0;
      } else if (keyName === 'end') {
        cursor = chars.length;
      } else if (keyName === 'backspace') {
        if (cursor > 0) {
          chars.splice(cursor - 1, 1);
          cursor -= 1;
          value = chars.join('');
          changed = true;
        }
      } else if (keyName === 'delete') {
        if (cursor < chars.length) {
          chars.splice(cursor, 1);
          value = chars.join('');
          changed = true;
        }
      } else if (key.ctrl && keyName === 'u') {
        value = '';
        cursor = 0;
        changed = true;
      } else if (key.ctrl && keyName === 'w') {
        if (cursor > 0) {
          let start = cursor;
          while (start > 0 && /\s/.test(chars[start - 1])) start -= 1;
          while (start > 0 && !/\s/.test(chars[start - 1])) start -= 1;
          chars.splice(start, cursor - start);
          cursor = start;
          value = chars.join('');
          changed = true;
        }
      } else if (key.ctrl && keyName === 'a') {
        cursor = 0;
      } else if (key.ctrl && keyName === 'e') {
        cursor = chars.length;
      } else if (!key.ctrl && !key.meta && key.str) {
        const incoming = Array.from(key.str).filter((char) => {
          const cp = char.codePointAt(0);
          return cp >= 0x20 && cp !== 0x7f && !(cp >= 0x80 && cp < 0xa0);
        });
        if (incoming.length) {
          chars.splice(cursor, 0, ...incoming);
          cursor += incoming.length;
          value = chars.join('');
          changed = true;
        }
      }
      if (changed) error = '';
      return undefined;
    },
  );
}

function noticeTui(session, config) {
  return session.interact(
    (cols, rows) => {
      const width = Math.min(appWidth(cols), config.width || 78);
      const contentWidth = Math.max(1, width - 4);
      const lines = [];
      for (const block of config.blocks || []) {
        const item = typeof block === 'string' ? { text: block } : block;
        const text = String(item.text ?? '');
        const wrapped =
          text.length > 0 ? (item.wrap === false ? [clipPlain(text, contentWidth)] : wrapPlain(text, contentWidth)) : [''];
        const styles = [];
        if (item.tone === 'accent') styles.push(TUI.accent);
        else if (item.tone === 'success') styles.push(TUI.green);
        else if (item.tone === 'error') styles.push(TUI.red);
        else if (item.tone === 'warn') styles.push(TUI.amber);
        else if (item.tone === 'dim') styles.push(TUI.dim);
        else styles.push(TUI.text);
        if (item.bold) styles.push(TUI.bold);
        for (const line of wrapped) lines.push(line ? ansiPaint(line, ...styles) : '');
      }
      const box = boxed({
        width,
        title: config.boxTitle || '',
        right: config.boxRight || '',
        lines,
        align: config.align || 'center',
      });
      return renderScreen({
        cols,
        rows,
        context: config.context || 'Info',
        right: config.right || '',
        hints: config.hints || [['Enter / Esc', 'tutup']],
        body: centerVertically(box, Math.max(0, rows - 4)),
      });
    },
    (key) => {
      if (key.name === 'enter' || key.name === 'escape') return { done: true, value: null };
      return undefined;
    },
  );
}

function alertTui(session, title, message) {
  return noticeTui(session, {
    context: 'Kesalahan',
    boxTitle: title || 'Kesalahan',
    right: 'gagal',
    blocks: [{ text: message || 'Terjadi kesalahan.', tone: 'text' }],
    hints: [['Enter / Esc', 'tutup']],
  });
}

function videoTuiMeta(item) {
  const meta = videoMeta(item).join(' · ');
  if (meta) return meta;
  const id = pickId(item);
  return id === null ? '' : `#${id}`;
}

function streamFormat(stream) {
  const source = pickDownloadUrl(stream);
  if (!source) return '';
  return isMp4Url(source) ? 'MP4' : 'HLS';
}

function renderDetailFrame({ cols, rows, info, currentId, streamIndex, view }) {
  const width = appWidth(cols);
  const bodyHeight = Math.max(1, Math.floor(rows) - 4);
  const streams = Array.isArray(info.vod_collection) ? info.vod_collection : [];
  const seasons = Array.isArray(info.series_info) ? info.series_info : [];
  const options = Array.isArray(info.audio_type_option) ? info.audio_type_option : [];
  const name = String(info.vod_name || info.name || `#${currentId}`);
  const titleLines = wrapText(name, width, bodyHeight >= 18 ? 2 : 1);
  const metaParts = [];
  if (info.type_pid === 1) metaParts.push('Film');
  else if (info.type_pid === 2) metaParts.push('Serial TV');
  if (info.vod_year) metaParts.push(String(info.vod_year));
  if (Number(info.vod_douban_score) > 0) metaParts.push(`Score ${info.vod_douban_score}`);
  if (info.vod_total !== undefined && info.vod_total !== null && Number(info.vod_total) > 1) {
    metaParts.push(`${info.vod_total} eps`);
  }
  const infoParts = [];
  infoParts.push(`Audio ${info.audio_type ?? '-'}${options.length ? ` (${options.length} pilihan)` : ''}`);
  if (seasons.length) infoParts.push(`${seasons.length} season`);
  if (info.vod_tag) infoParts.push(`Genre ${String(info.vod_tag)}`);
  if (info.production_country) infoParts.push(`Negara ${String(info.production_country)}`);
  const body = [];
  for (const line of titleLines) body.push(ansiPaint(line, TUI.text, TUI.bold));
  if (bodyHeight >= 10) {
    body.push(ansiPaint(clipPlain(metaParts.join(' · ') || `ID ${currentId}`, width), TUI.dim));
  }
  if (bodyHeight >= 12) body.push(ansiPaint(clipPlain(infoParts.join(' · '), width), TUI.dim));
  if (bodyHeight - body.length >= 8) body.push('');
  let remaining = bodyHeight - body.length;
  const blurb = info.vod_blurb
    ? String(info.vod_blurb)
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : '';
  let synopsis = null;
  if (blurb && remaining >= 6) {
    const maxHeight = Math.min(7, remaining - 1 - 4);
    if (maxHeight >= 3) {
      const lines = wrapText(blurb, Math.max(1, width - 4), maxHeight - 2);
      synopsis = { lines, height: Math.min(maxHeight, lines.length + 2) };
    }
  }
  if (synopsis) {
    const synopsisBox = boxed({
      width,
      height: synopsis.height,
      title: 'Sinopsis',
      lines: synopsis.lines.map((line) => ansiPaint(line, TUI.text)),
    });
    body.push(...synopsisBox);
    body.push('');
    remaining -= synopsis.height + 1;
  }
  const episodeHeight = Math.max(3, remaining);
  const contentWidth = Math.max(1, width - 4);
  const contentLines = [];
  if (streams.length) {
    const visible = Math.max(1, episodeHeight - 2);
    if (streamIndex < view.offset) view.offset = streamIndex;
    if (streamIndex >= view.offset + visible) view.offset = streamIndex - visible + 1;
    view.offset = Math.max(0, Math.min(view.offset, Math.max(0, streams.length - visible)));
    for (let row = 0; row < visible; row += 1) {
      const itemIndex = view.offset + row;
      if (itemIndex >= streams.length) break;
      const stream = streams[itemIndex];
      const label = stream.title || stream.collection || `Episode ${itemIndex + 1}`;
      const meta = [streamFormat(stream), stream.duration ? String(stream.duration) : ''].filter(Boolean).join(' · ');
      contentLines.push(renderListRow({ label, meta }, itemIndex, contentWidth, itemIndex === streamIndex));
    }
  } else {
    contentLines.push(ansiPaint('Tidak ada stream untuk judul ini.', TUI.dim));
  }
  const episodesBox = boxed({
    width,
    height: episodeHeight,
    title: 'Episode',
    right: streams.length ? `${streamIndex + 1}/${streams.length}` : '',
    lines: contentLines,
    align: streams.length ? 'left' : 'center',
  });
  body.push(...episodesBox);
  const hints = [];
  if (streams.length) {
    hints.push(['↑↓', 'episode'], ['Enter', 'putar lokal'], ['d', 'unduh']);
  }
  if (seasons.length) hints.push(['s', 'season']);
  hints.push(['a', 'audio'], ['Esc', 'kembali']);
  return renderScreen({
    cols,
    rows,
    context: 'Detail',
    right: `ID ${currentId}`,
    hints,
    body,
  });
}

function mainMenuTui(session) {
  const items = [
    { label: 'Cari', meta: 'Cari film atau serial', shortcut: '1', value: 'search' },
    { label: 'Hot search', meta: 'Yang sedang ramai', shortcut: '2', value: 'hot' },
    { label: 'Rekomendasi / terkait', meta: 'Pilihan untuk kamu', shortcut: '3', value: 'recommend' },
    { label: 'Kategori / filter', meta: 'Film dan serial TV', shortcut: '4', value: 'category' },
    { label: 'Channel', meta: 'Jelajahi channel', shortcut: '5', value: 'channels' },
    { label: 'Topik', meta: 'Kumpulan tema', shortcut: '6', value: 'topics' },
    { label: 'Detail & stream', meta: 'Buka berdasarkan ID', shortcut: '7', value: 'detail' },
    { label: 'Keluar', meta: 'Tutup aplikasi', shortcut: '0', number: '0', value: 'quit' },
  ];
  return selectTui(session, {
    context: 'Menu utama',
    boxTitle: 'Jelajahi',
    items,
    extraKeys: { q: 'quit' },
    hints: [
      ['↑↓', 'pilih'],
      ['Enter', 'buka'],
      ['1-7', 'pintasan'],
      ['q / Esc', 'keluar'],
    ],
  }).then((result) => {
    if (result.kind === 'item') return result.item.value === 'quit' ? null : result.item.value;
    return null;
  });
}

async function browseTui(session, options) {
  const paged = options.paged !== false;
  const pages = new Map();
  let page = Math.max(1, Number(options.page) || 1);
  let lastPage = page;
  let index = 0;
  while (true) {
    let items;
    try {
      if (!pages.has(page)) {
        const loaded = await session.loading(`Memuat halaman ${page}...`, () => options.loader(page), {
          context: options.context,
          title: 'Memuat daftar',
        });
        pages.set(page, Array.isArray(loaded) ? loaded : []);
      }
      items = pages.get(page);
    } catch (error) {
      if (error instanceof TuiAbort) throw error;
      await alertTui(session, 'Gagal memuat daftar', error.message);
      if (pages.has(lastPage)) {
        page = lastPage;
        continue;
      }
      return;
    }
    lastPage = page;
    const selectItems = items.map((item) => ({
      label: pickTitle(item) || '(tanpa judul)',
      meta: videoTuiMeta(item),
      value: item,
    }));
    const hints = [
      ['↑↓', 'pilih'],
      ['Enter', 'detail'],
    ];
    if (paged) hints.push(['n', 'berikutnya'], ['p', 'sebelumnya']);
    hints.push(['Esc', 'kembali']);
    const result = await selectTui(session, {
      context: options.context,
      right: paged ? `Hal ${page}` : '',
      boxTitle: options.boxTitle || 'Daftar',
      subtitle: options.subtitle || '',
      items: selectItems,
      initialIndex: index,
      emptyMessage: paged ? 'Tidak ada hasil di halaman ini.' : 'Tidak ada hasil.',
      extraKeys: paged ? { n: 'next', p: 'prev' } : {},
      hints,
    });
    if (result.kind === 'cancel') return;
    if (result.kind === 'item') {
      index = result.index;
      const id = pickId(result.item.value);
      if (id === null) {
        await alertTui(session, 'Data tidak lengkap', 'Item ini tidak memiliki ID.');
        continue;
      }
      await detailTui(session, id);
      continue;
    }
    if (result.kind === 'key') {
      if (result.key === 'next') {
        page += 1;
        index = 0;
      } else if (result.key === 'prev') {
        page = Math.max(1, page - 1);
        index = 0;
      }
    }
  }
}

function filterItems(values, emptyLabel, current) {
  const unique = [];
  for (const value of Array.isArray(values) ? values : []) {
    if (value === 'Semua') continue;
    const text = String(value);
    if (!unique.includes(text)) unique.push(text);
  }
  const items = [{ label: emptyLabel, value: '' }, ...unique.map((value) => ({ label: value, value }))];
  const initialIndex = Math.max(
    0,
    items.findIndex((item) => String(item.value) === String(current ?? '')),
  );
  return { items, initialIndex };
}

async function categoryTui(session) {
  const types = await session.loading('Memuat kategori...', () => fetchTypes(), {
    context: 'Kategori',
    title: 'Memuat kategori',
  });
  if (!Array.isArray(types) || !types.length) {
    await alertTui(session, 'Kategori kosong', 'Tidak ada kategori yang tersedia.');
    return;
  }
  let step = 0;
  let type = null;
  const filters = { genre: '', year: '', sort: '' };
  const filterConfig = [
    { key: 'genre', field: 'type', title: 'Genre', emptyLabel: 'Semua genre' },
    { key: 'year', field: 'year', title: 'Tahun', emptyLabel: 'Semua tahun' },
    { key: 'sort', field: 'sort', title: 'Urutan', emptyLabel: 'Default' },
  ];
  while (step < 4) {
    if (step === 0) {
      const result = await selectTui(session, {
        context: 'Kategori / filter',
        right: '1/4',
        boxTitle: 'Jenis',
        items: types.map((item) => ({
          label: item.name || String(item.id),
          meta: `#${item.id}`,
          value: item,
        })),
        initialIndex: type ? Math.max(0, types.indexOf(type)) : 0,
        hints: [['↑↓', 'pilih'], ['Enter', 'lanjut'], ['Esc', 'kembali']],
      });
      if (result.kind !== 'item') return;
      const nextType = result.item.value;
      if (!type || String(nextType.id) !== String(type.id)) {
        filters.genre = '';
        filters.year = '';
        filters.sort = '';
      }
      type = nextType;
      step = 1;
      continue;
    }
    const current = filterConfig[step - 1];
    const groups = {};
    (type.msg || []).forEach((group) => {
      groups[group.name] = Array.isArray(group.data) ? group.data : [];
    });
    const { items, initialIndex } = filterItems(groups[current.field] || [], current.emptyLabel, filters[current.key]);
    const result = await selectTui(session, {
      context: `Kategori / ${type.name || type.id}`,
      right: `${step + 1}/4`,
      boxTitle: current.title,
      items,
      initialIndex,
      hints: [['↑↓', 'pilih'], ['Enter', step === 3 ? 'tampilkan' : 'lanjut'], ['Esc', step > 1 ? 'kembali' : 'batal']],
    });
    if (result.kind === 'item') {
      filters[current.key] = result.item.value;
      step += 1;
    } else {
      step -= 1;
    }
  }
  const subtitle = [filters.genre, filters.year, filters.sort].filter(Boolean).join(' · ') || 'Semua film dan serial';
  await browseTui(session, {
    context: `Kategori / ${type.name || type.id}`,
    subtitle,
    boxTitle: 'Hasil',
    loader: (page) =>
      fetchScreen({
        typeId: type.id,
        genre: filters.genre,
        year: filters.year,
        sort: filters.sort,
        page,
      }),
  });
}

async function channelsTui(session) {
  const channels = await session.loading('Memuat channel...', () => fetchChannels(), {
    context: 'Channel',
    title: 'Memuat channel',
  });
  if (!Array.isArray(channels) || !channels.length) {
    await alertTui(session, 'Channel kosong', 'Tidak ada channel yang tersedia.');
    return;
  }
  const result = await selectTui(session, {
    context: 'Channel',
    boxTitle: 'Daftar channel',
    items: channels.map((channel) => {
      const typeLabel =
        channel.vod_type_id === 1
          ? 'Film'
          : channel.vod_type_id === 2
            ? 'Serial TV'
            : channel.vod_type_id
              ? `Tipe ${channel.vod_type_id}`
              : '';
      return {
        label: channel.channel_name || `Channel ${channel.id}`,
        meta: [typeLabel, `#${channel.id}`].filter(Boolean).join(' · '),
        value: channel,
      };
    }),
    hints: [['↑↓', 'pilih'], ['Enter', 'buka'], ['Esc', 'kembali']],
  });
  if (result.kind !== 'item') return;
  const channel = result.item.value;
  const modules = await session.loading(`Memuat ${channel.channel_name || 'channel'}...`, () => fetchChannelInfo(channel.id, 1), {
    context: `Channel / ${channel.channel_name || channel.id}`,
    title: 'Memuat isi channel',
  });
  const summary = summarizeChannel(modules);
  if (!summary.videos.length && !summary.topics.length) {
    await alertTui(session, 'Channel kosong', 'Tidak ada video atau topik di channel ini.');
    return;
  }
  const items = [
    ...summary.videos.map((video) => ({
      label: pickTitle(video) || '(tanpa judul)',
      meta: ['Video', video.module_name || video.block_name || '', video.vod_year ? String(video.vod_year) : '']
        .filter(Boolean)
        .join(' · '),
      value: { type: 'video', item: video },
    })),
    ...summary.topics.map((topic) => ({
      label: topic.name || String(topic.id),
      meta: ['Topik', topic.module_name || ''].filter(Boolean).join(' · '),
      value: { type: 'topic', topic },
    })),
  ];
  let index = 0;
  while (true) {
    const pick = await selectTui(session, {
      context: `Channel / ${channel.channel_name || channel.id}`,
      subtitle: `${summary.videos.length} video · ${summary.topics.length} topik`,
      boxTitle: 'Isi channel',
      items,
      initialIndex: index,
      hints: [['↑↓', 'pilih'], ['Enter', 'buka'], ['Esc', 'kembali']],
    });
    if (pick.kind !== 'item') return;
    index = pick.index;
    const value = pick.item.value;
    if (value.type === 'video') {
      const id = pickId(value.item);
      if (id === null) {
        await alertTui(session, 'Data tidak lengkap', 'Video ini tidak memiliki ID.');
        continue;
      }
      await detailTui(session, id);
    } else {
      const topic = value.topic;
      await browseTui(session, {
        context: `Topik / ${topic.name || topic.id}`,
        boxTitle: 'Video',
        loader: async (page) => {
          const data = await fetchTopicVideos(topic.id, 0, page);
          return Array.isArray(data.vod_list) ? data.vod_list : [];
        },
      });
    }
  }
}

async function topicsTui(session) {
  const data = await session.loading('Memuat topik...', () => fetchTopics(), {
    context: 'Topik',
    title: 'Memuat topik',
  });
  const pids = Array.isArray(data && data.pid_list) ? data.pid_list : [];
  const topics = Array.isArray(data && data.topic_list) ? data.topic_list : [];
  if (!topics.length) {
    await alertTui(session, 'Topik kosong', 'Tidak ada topik yang tersedia.');
    return;
  }
  let pid = 0;
  if (pids.length) {
    const pidPick = await selectTui(session, {
      context: 'Topik',
      right: '1/2',
      boxTitle: 'PID',
      items: [
        { label: 'Semua', meta: 'PID 0', value: 0 },
        ...pids.map((item) => ({ label: item.name || `PID ${item.pid}`, meta: `PID ${item.pid}`, value: item.pid })),
      ],
      hints: [['↑↓', 'pilih'], ['Enter', 'lanjut'], ['Esc', 'kembali']],
    });
    if (pidPick.kind !== 'item') return;
    pid = pidPick.item.value;
  }
  const topicPick = await selectTui(session, {
    context: 'Topik',
    right: pids.length ? '2/2' : '',
    boxTitle: 'Daftar topik',
    items: topics.map((topic) => ({
      label: topic.name || String(topic.id),
      meta: `#${topic.id}`,
      value: topic,
    })),
    hints: [['↑↓', 'pilih'], ['Enter', 'buka'], ['Esc', 'kembali']],
  });
  if (topicPick.kind !== 'item') return;
  const topic = topicPick.item.value;
  await browseTui(session, {
    context: `Topik / ${topic.name || topic.id}`,
    subtitle: `PID ${pid}`,
    boxTitle: 'Video',
    loader: async (page) => {
      const result = await fetchTopicVideos(topic.id, pid, page);
      return Array.isArray(result.vod_list) ? result.vod_list : [];
    },
  });
}

async function pickSeasonTui(session, seasons, currentId) {
  const items = seasons.map((season, index) => ({
    label: `Season ${season.series ?? index + 1}`,
    meta: `${String(season.vod_id) === String(currentId) ? 'aktif · ' : ''}#${season.vod_id ?? '-'}${season.default ? ' · default' : ''}`,
    value: season,
  }));
  const result = await selectTui(session, {
    context: 'Detail / Season',
    boxTitle: 'Pilih season',
    items,
    hints: [['↑↓', 'pilih'], ['Enter', 'buka'], ['Esc', 'batal']],
  });
  return result.kind === 'item' ? result.item.value : null;
}

async function pickAudioTui(session, info) {
  const options = Array.isArray(info.audio_type_option) ? info.audio_type_option : [];
  if (options.length) {
    const items = options.map((option, index) => ({
      label: String(option.type_name || option.name || `Audio ${option.type ?? index + 1}`),
      meta: `tipe ${option.type ?? '-'}${String(option.type) === String(info.audio_type) ? ' · aktif' : ''}`,
      value: option.type,
    }));
    const result = await selectTui(session, {
      context: 'Detail / Audio',
      boxTitle: 'Pilih audio',
      items,
      hints: [['↑↓', 'pilih'], ['Enter', 'pakai'], ['Esc', 'batal']],
    });
    return result.kind === 'item' ? { value: result.item.value } : null;
  }
  const value = await promptTui(session, {
    context: 'Detail / Audio',
    title: 'Audio type',
    message: 'Masukkan tipe audio (kosongkan untuk default).',
    initial: String(info.audio_type ?? ''),
    allowEmpty: true,
    validate: (input) => (/^\d*$/.test(input) ? null : 'Gunakan angka.'),
  });
  if (value === null) return null;
  return { value: value === '' ? undefined : value };
}

async function playTui(session, info, stream) {
  let player;
  try {
    player = await session.loading('Menyiapkan pemutar lokal...', () => startPlayerServer(stream, { info }), {
      context: 'Pemutar lokal',
      title: 'Menyiapkan pemutar',
    });
  } catch (error) {
    if (error instanceof TuiAbort) throw error;
    await alertTui(session, 'Gagal memutar', error.message);
    return;
  }
  try {
    await noticeTui(session, {
      context: 'Pemutar lokal',
      right: 'aktif',
      boxTitle: 'Server lokal',
      blocks: [
        { text: 'Pemutar siap di browser', tone: 'success', bold: true },
        { text: player.title, tone: 'dim' },
        { text: '' },
        { text: player.url, tone: 'accent', bold: true },
        { text: '' },
        { text: 'Buka URL di atas, lalu tekan Enter atau Esc untuk menghentikan server.', tone: 'text' },
      ],
      hints: [['Enter / Esc', 'hentikan server']],
    });
  } finally {
    await player.close().catch(() => {});
  }
}

async function downloadTui(session, info, stream, vodId) {
  let result;
  try {
    result = await session.progress({
      context: 'Unduh',
      title: 'Mengunduh',
      subtitle: [info.vod_name, stream.title || stream.collection].filter(Boolean).join(' · '),
      task: (update, signal) =>
        downloadStream(stream, {
          info,
          vodId,
          quiet: true,
          onProgress: update,
          signal,
        }),
    });
  } catch (error) {
    if (error instanceof TuiAbort || session.aborted || (error && error.name === 'AbortError')) throw new TuiAbort();
    await alertTui(session, 'Unduhan gagal', error.message);
    return;
  }
  const heading = [result.title, result.episode].filter(Boolean).join(' · ');
  const details = [
    String(result.type || '').toUpperCase(),
    formatBytes(result.bytes),
    result.segments ? `${result.segments} segmen` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  await noticeTui(session, {
    context: 'Unduh',
    right: 'selesai',
    boxTitle: 'Unduhan selesai',
    blocks: [
      ...(heading ? [{ text: heading, tone: 'dim' }] : []),
      { text: '' },
      { text: result.saved, tone: 'accent', bold: true },
      { text: '' },
      { text: details, tone: 'success', bold: true },
    ],
    hints: [['Enter / Esc', 'tutup']],
  });
}

async function detailTui(session, initialId, initialAudio) {
  let currentId = String(initialId);
  let audio = initialAudio;
  let info;
  try {
    info = await session.loading('Memuat detail...', () => fetchVodInfo(currentId, audio), {
      context: 'Detail',
      title: 'Memuat detail',
    });
  } catch (error) {
    if (error instanceof TuiAbort) throw error;
    await alertTui(session, 'Gagal memuat detail', error.message);
    return;
  }
  let streamIndex = 0;
  const view = { offset: 0 };
  while (true) {
    const streams = Array.isArray(info.vod_collection) ? info.vod_collection : [];
    const seasons = Array.isArray(info.series_info) ? info.series_info : [];
    if (streamIndex >= streams.length) streamIndex = Math.max(0, streams.length - 1);
    const result = await session.interact(
      (cols, rows) => renderDetailFrame({ cols, rows, info, currentId, streamIndex, view }),
      (key) => {
        const token = tuiKeyToken(key);
        if (key.name === 'up' || token === 'k') {
          if (streamIndex > 0) streamIndex -= 1;
          return undefined;
        }
        if (key.name === 'down' || token === 'j') {
          if (streamIndex < streams.length - 1) streamIndex += 1;
          return undefined;
        }
        if (key.name === 'pageup') {
          streamIndex = Math.max(0, streamIndex - 10);
          return undefined;
        }
        if (key.name === 'pagedown') {
          streamIndex = Math.min(Math.max(0, streams.length - 1), streamIndex + 10);
          return undefined;
        }
        if (key.name === 'home') {
          streamIndex = 0;
          return undefined;
        }
        if (key.name === 'end') {
          streamIndex = Math.max(0, streams.length - 1);
          return undefined;
        }
        if (key.name === 'enter') {
          if (!streams.length) return undefined;
          return { done: true, value: { kind: 'play', index: streamIndex } };
        }
        if (token === 'd') {
          if (!streams.length) return undefined;
          return { done: true, value: { kind: 'download', index: streamIndex } };
        }
        if (token === 's' && seasons.length) return { done: true, value: { kind: 'season' } };
        if (token === 'a') return { done: true, value: { kind: 'audio' } };
        if (key.name === 'escape' || token === 'b') return { done: true, value: { kind: 'cancel' } };
        return undefined;
      },
    );
    if (result.kind === 'cancel') return;
    if (result.kind === 'play') {
      const stream = streams[result.index];
      if (stream) await playTui(session, info, stream);
      streamIndex = result.index;
      continue;
    }
    if (result.kind === 'download') {
      const stream = streams[result.index];
      if (stream) await downloadTui(session, info, stream, currentId);
      streamIndex = result.index;
      continue;
    }
    if (result.kind === 'season') {
      const season = await pickSeasonTui(session, seasons, currentId);
      if (!season) continue;
      if (season.vod_id === undefined || season.vod_id === null) {
        await alertTui(session, 'Season tidak valid', 'Season ini tidak memiliki vod_id.');
        continue;
      }
      const nextId = String(season.vod_id);
      try {
        info = await session.loading('Memuat season...', () => fetchVodInfo(nextId, audio), {
          context: 'Detail',
          title: 'Memuat season',
        });
        currentId = nextId;
        streamIndex = 0;
        view.offset = 0;
      } catch (error) {
        if (error instanceof TuiAbort) throw error;
        await alertTui(session, 'Gagal memuat season', error.message);
      }
      continue;
    }
    if (result.kind === 'audio') {
      const picked = await pickAudioTui(session, info);
      if (!picked) continue;
      const nextAudio = picked.value;
      try {
        info = await session.loading('Menyiapkan audio...', () => fetchVodInfo(currentId, nextAudio), {
          context: 'Detail',
          title: 'Memuat audio',
        });
        audio = nextAudio;
        streamIndex = 0;
        view.offset = 0;
      } catch (error) {
        if (error instanceof TuiAbort) throw error;
        await alertTui(session, 'Gagal memuat audio', error.message);
      }
    }
  }
}

async function runTuiChoice(session, choice) {
  if (choice === 'search') {
    const query = await promptTui(session, {
      context: 'Cari',
      right: 'kata kunci',
      title: 'Cari judul',
      message: 'Masukkan kata kunci film atau serial.',
      placeholder: 'mis. avengers',
      emptyMessage: 'Kata kunci tidak boleh kosong.',
      validate: (value) => (value ? null : 'Kata kunci tidak boleh kosong.'),
    });
    if (!query) return;
    await browseTui(session, {
      context: `Cari / ${query}`,
      boxTitle: 'Hasil pencarian',
      loader: (page) => fetchSearchResults(query, page),
    });
    return;
  }
  if (choice === 'hot') {
    await browseTui(session, {
      context: 'Hot search',
      boxTitle: 'Trending',
      paged: false,
      loader: () => fetchHotSearch(),
    });
    return;
  }
  if (choice === 'recommend') {
    await browseTui(session, {
      context: 'Rekomendasi / terkait',
      boxTitle: 'Untuk kamu',
      loader: (page) => fetchRecommend(page),
    });
    return;
  }
  if (choice === 'category') {
    await categoryTui(session);
    return;
  }
  if (choice === 'channels') {
    await channelsTui(session);
    return;
  }
  if (choice === 'topics') {
    await topicsTui(session);
    return;
  }
  if (choice === 'detail') {
    const id = await promptTui(session, {
      context: 'Detail',
      right: 'ID',
      title: 'Buka detail',
      message: 'Masukkan ID film atau serial.',
      placeholder: 'mis. 323313880',
      emptyMessage: 'ID tidak boleh kosong.',
      validate: (value) => (/^\d+$/.test(value) ? null : 'ID harus berupa angka.'),
    });
    if (id) await detailTui(session, id);
  }
}

async function runTui(session) {
  await session.loading('Menyambungkan ke CineMaID...', () => ensureToken(), {
    context: 'CineMaID',
    title: 'Menyambungkan',
  });
  while (!session.aborted) {
    const choice = await mainMenuTui(session);
    if (!choice) break;
    try {
      await runTuiChoice(session, choice);
    } catch (error) {
      if (error instanceof TuiAbort) throw error;
      await alertTui(session, 'Terjadi kesalahan', error.message);
    }
  }
}

async function interactiveTui() {
  const session = new TuiSession();
  try {
    session.start();
    await runTui(session);
  } catch (error) {
    if (!(error instanceof TuiAbort)) throw error;
  } finally {
    session.close();
  }
}

async function interactive() {
  if (process.stdin.isTTY && process.stdout.isTTY) return interactiveTui();
  return interactivePlain();
}

function parseFlags(values) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (!value.startsWith('--')) {
      positional.push(value);
      continue;
    }
    const key = value.slice(2);
    if (!key) continue;
    if (key === 'json' || key === 'help') {
      flags[key] = true;
      continue;
    }
    const next = values[index + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      index += 1;
    } else {
      flags[key] = true;
    }
  }
  return { positional, flags };
}

function numberFlag(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : fallback;
}

function selectStream(streams, episode) {
  const wanted = String(episode).trim();
  const byTitle = streams.find(
    (stream) => String(stream.title) === wanted || String(stream.collection) === wanted,
  );
  if (byTitle) return byTitle;
  const index = Number(wanted);
  if (Number.isInteger(index) && index >= 1 && index <= streams.length) return streams[index - 1];
  const byId = streams.find((stream) => String(stream.id) === wanted);
  if (byId) return byId;
  throw new Error(`Episode ${episode} tidak ditemukan`);
}

function signMediaUrl(value) {
  const url = new URL(value);
  const wsTime = Math.floor(Date.now() / 1000).toString(16);
  const wsSecret = crypto.createHash('md5').update(MEDIA_KEY + url.pathname + wsTime).digest('hex');
  url.search = `?wsSecret=${wsSecret}&wsTime=${wsTime}`;
  return url.toString();
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function mediaRequest(value, options = {}) {
  const response = await fetch(signMediaUrl(value), {
    method: options.method || 'GET',
    headers: {
      'User-Agent': 'Mozi',
      Accept: '*/*',
      ...(options.headers || {}),
    },
    signal: options.signal,
  });
  if (!response.ok) {
    const body = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120);
    throw new Error(`Media HTTP ${response.status}: ${new URL(value).pathname}${body ? ` (${body})` : ''}`);
  }
  return response;
}

function mediaAbortError() {
  const error = new Error('Pengunduhan dihentikan');
  error.name = 'AbortError';
  return error;
}

async function withMediaRetry(task, signal) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (signal && signal.aborted) break;
    try {
      return await task();
    } catch (error) {
      lastError = error;
      if (attempt < 2 && !(signal && signal.aborted)) await delay(300 * (attempt + 1));
    }
  }
  throw lastError || mediaAbortError();
}

function fetchMediaText(value, signal) {
  return withMediaRetry(async () => {
    const response = await mediaRequest(value, { signal });
    return response.text();
  }, signal);
}

function fetchMediaBuffer(value, signal) {
  return withMediaRetry(async () => {
    const response = await mediaRequest(value, { signal });
    return Buffer.from(await response.arrayBuffer());
  }, signal);
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(1)} ${units[unit]}`;
}

function pickDownloadUrl(stream) {
  const candidates = [stream && stream.vod_url, stream && stream.down_url].filter(Boolean);
  const direct = candidates.find((value) => /\.mp4$/i.test(new URL(value).pathname));
  return direct || candidates[0] || '';
}

function isMp4Url(value) {
  return /\.mp4$/i.test(new URL(value).pathname);
}

function streamPlayUrl(stream) {
  const source = pickDownloadUrl(stream);
  return source ? signMediaUrl(source) : '';
}

function sanitizeFileName(value) {
  return String(value || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .replace(/[. ]+$/g, '');
}

function defaultFileName(info, stream, extension) {
  const data = info || {};
  const item = stream || {};
  const title = sanitizeFileName(data.vod_name || data.name || data.id) || 'video';
  const label = sanitizeFileName(item.title || item.collection);
  const suffix = label && (Number(data.type_pid) === 2 || label !== '1') ? ` - ${label}` : '';
  return `${title}${suffix}${extension}`;
}

async function resolveDestination(output, info, stream, extension) {
  const fallback = defaultFileName(info, stream, extension);
  if (!output) return path.resolve(fallback);
  const resolved = path.resolve(output);
  let isDir = /[\\/]$/.test(String(output));
  if (!isDir) {
    try {
      isDir = (await fsp.stat(resolved)).isDirectory();
    } catch {}
  }
  if (isDir) return path.join(resolved, fallback);
  return path.extname(resolved) ? resolved : resolved + extension;
}

async function writeAll(handle, buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset);
    offset += bytesWritten;
  }
}

async function downloadMp4(url, dest, quiet, onProgress, signal) {
  const response = await withMediaRetry(() => mediaRequest(url, { signal }), signal);
  if (!response.body) throw new Error('Respons video kosong');
  const total = Number(response.headers.get('content-length')) || 0;
  if (!quiet) console.log(`Mengunduh MP4: ${dest}${total ? ` (${formatBytes(total)})` : ''}`);
  const temp = `${dest}.part`;
  let handle = null;
  let bytes = 0;
  let lastPercent = -1;
  let lastTime = Date.now();
  let lastNotify = 0;
  const notify = (force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastNotify < 100) return;
    lastNotify = now;
    onProgress({
      type: 'mp4',
      dest,
      bytes,
      total,
      percent: total ? Math.min(100, Math.floor((bytes / total) * 100)) : null,
    });
  };
  notify(true);
  try {
    handle = await fsp.open(temp, 'w');
    for await (const chunk of response.body) {
      const buffer = Buffer.from(chunk);
      await writeAll(handle, buffer);
      bytes += buffer.length;
      notify();
      if (!quiet) {
        const now = Date.now();
        if (total) {
          const percent = Math.floor((bytes / total) * 100);
          if (percent >= lastPercent + 5 || now - lastTime >= 5000) {
            lastPercent = percent;
            lastTime = now;
            console.log(`  ${Math.min(percent, 100)}% (${formatBytes(bytes)}/${formatBytes(total)})`);
          }
        } else if (now - lastTime >= 5000) {
          lastTime = now;
          console.log(`  ${formatBytes(bytes)}`);
        }
      }
    }
    await handle.close();
    handle = null;
    await fsp.rename(temp, dest);
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await fsp.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  notify(true);
  if (!quiet) console.log(`Selesai: ${dest} (${formatBytes(bytes)})`);
  return { bytes };
}

function parseHlsPlaylist(text, baseUrl) {
  const lines = String(text)
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.includes('#EXTM3U')) throw new Error('Playlist HLS tidak valid');
  const variants = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].startsWith('#EXT-X-STREAM-INF:')) continue;
    const bandwidth = /BANDWIDTH=(\d+)/.exec(lines[index]);
    let next = index + 1;
    while (next < lines.length && lines[next].startsWith('#')) next += 1;
    if (next < lines.length) {
      variants.push({
        url: new URL(lines[next], baseUrl).toString(),
        bandwidth: bandwidth ? Number(bandwidth[1]) : 0,
      });
    }
  }
  if (variants.length) {
    variants.sort((a, b) => b.bandwidth - a.bandwidth);
    return { type: 'master', url: variants[0].url };
  }
  for (const line of lines) {
    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      throw new Error('HLS dengan EXT-X-BYTERANGE belum didukung');
    }
    if (!line.startsWith('#EXT-X-KEY:')) continue;
    const method = /METHOD=([^,]+)/.exec(line);
    if (!method || method[1].toUpperCase() !== 'NONE') {
      throw new Error('HLS terenkripsi belum didukung');
    }
  }
  let initUrl = null;
  for (const line of lines) {
    if (!line.startsWith('#EXT-X-MAP:')) continue;
    const uri = /URI="([^"]+)"/.exec(line);
    if (!uri) throw new Error('EXT-X-MAP HLS tidak valid');
    if (initUrl) throw new Error('EXT-X-MAP ganda belum didukung');
    initUrl = new URL(uri[1], baseUrl).toString();
  }
  const segments = lines
    .filter((line) => !line.startsWith('#'))
    .map((line) => new URL(line, baseUrl).toString());
  if (!segments.length) throw new Error('Playlist HLS tidak memiliki segmen');
  return { type: 'media', segments, initUrl };
}

async function loadHlsSource(value, depth = 0, signal) {
  if (depth > 3) throw new Error('Master playlist HLS terlalu dalam');
  const text = await fetchMediaText(value, signal);
  const parsed = parseHlsPlaylist(text, value);
  if (parsed.type === 'master') return loadHlsSource(parsed.url, depth + 1, signal);
  return { text, url: value, playlist: parsed };
}

async function loadHlsPlaylist(value, signal) {
  const source = await loadHlsSource(value, 0, signal);
  return source.playlist;
}

async function downloadHls(playlist, dest, quiet, onProgress, signal) {
  const total = playlist.segments.length;
  if (!quiet) console.log(`Mengunduh HLS: ${dest} (${total} segmen)`);
  const temp = `${dest}.part`;
  const step = Math.max(1, Math.ceil(total / 20));
  let handle = null;
  let bytes = 0;
  let completed = 0;
  let lastCount = 0;
  let lastTime = Date.now();
  let lastNotify = 0;
  const notify = (force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastNotify < 100) return;
    lastNotify = now;
    onProgress({
      type: 'hls',
      dest,
      bytes,
      completed,
      segments: total,
      percent: total ? Math.min(100, Math.floor((completed / total) * 100)) : null,
    });
  };
  notify(true);
  try {
    handle = await fsp.open(temp, 'w');
    if (playlist.initUrl) {
      const buffer = await fetchMediaBuffer(playlist.initUrl, signal);
      await writeAll(handle, buffer);
      bytes += buffer.length;
    }
    for (const segment of playlist.segments) {
      const buffer = await fetchMediaBuffer(segment, signal);
      await writeAll(handle, buffer);
      bytes += buffer.length;
      completed += 1;
      notify();
      if (!quiet) {
        const now = Date.now();
        if (completed === total || completed - lastCount >= step || now - lastTime >= 5000) {
          lastCount = completed;
          lastTime = now;
          console.log(`  ${completed}/${total} segmen (${formatBytes(bytes)})`);
        }
      }
    }
    await handle.close();
    handle = null;
    await fsp.rename(temp, dest);
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await fsp.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  notify(true);
  if (!quiet) console.log(`Selesai: ${dest} (${formatBytes(bytes)})`);
  return { bytes, segments: total };
}

async function downloadStream(stream, options = {}) {
  const info = options.info || {};
  const quiet = Boolean(options.quiet);
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const signal = options.signal;
  const source = pickDownloadUrl(stream);
  if (!source) throw new Error('URL stream tidak tersedia');
  if (isMp4Url(source)) {
    const dest = await resolveDestination(options.output, info, stream, '.mp4');
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    const result = await downloadMp4(source, dest, quiet, onProgress, signal);
    return {
      id: info.id ?? options.vodId ?? null,
      title: info.vod_name || '',
      episode: stream.title || stream.collection || '',
      type: 'mp4',
      url: source,
      saved: dest,
      bytes: result.bytes,
    };
  }
  const playlist = await loadHlsPlaylist(source, signal);
  const extension = playlist.initUrl ? '.mp4' : '.ts';
  const dest = await resolveDestination(options.output, info, stream, extension);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const result = await downloadHls(playlist, dest, quiet, onProgress, signal);
  return {
    id: info.id ?? options.vodId ?? null,
    title: info.vod_name || '',
    episode: stream.title || stream.collection || '',
    type: 'hls',
    url: source,
    saved: dest,
    bytes: result.bytes,
    segments: result.segments,
  };
}

function encodeMediaPath(value) {
  return `/seg/${Buffer.from(value, 'utf8').toString('base64url')}`;
}

function rewriteHlsPlaylist(text, baseUrl) {
  return String(text)
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#EXT-X-MAP:')) {
        return trimmed.replace(
          /URI="([^"]+)"/,
          (_, uri) => `URI="${encodeMediaPath(new URL(uri, baseUrl).toString())}"`,
        );
      }
      if (trimmed.startsWith('#')) return line;
      return encodeMediaPath(new URL(trimmed, baseUrl).toString());
    })
    .join('\n');
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}

function playerHtml(title, isHls) {
  const safeTitle = escapeHtml(title);
  const script = isHls
    ? `<script src="https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js"></script>
<script>
const video = document.getElementById('video');
const status = document.getElementById('status');
const src = 'playlist.m3u8';
const clearStatus = () => { status.textContent = ''; };
video.addEventListener('playing', clearStatus);
video.addEventListener('canplay', clearStatus);
video.addEventListener('waiting', () => { status.textContent = 'Memuat...'; });
if (window.Hls && Hls.isSupported()) {
  const hls = new Hls();
  hls.on(Hls.Events.ERROR, (_, data) => {
    if (!data.fatal) return;
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
      status.textContent = 'Gagal memuat stream, mencoba ulang...';
      hls.startLoad();
    } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      status.textContent = 'Mencoba memulihkan pemutar...';
      hls.recoverMediaError();
    } else {
      status.textContent = 'Stream tidak dapat diputar: ' + data.details;
      hls.destroy();
    }
  });
  hls.loadSource(src);
  hls.attachMedia(video);
} else if (video.canPlayType('application/vnd.apple.mpegurl')) {
  video.src = src;
  video.addEventListener('error', () => { status.textContent = 'Stream gagal dimuat.'; });
} else {
  status.textContent = 'Browser ini belum mendukung HLS. Coba Safari atau Chrome terbaru.';
}
</script>`
    : `<script>
const video = document.getElementById('video');
const status = document.getElementById('status');
video.src = 'video.mp4';
video.addEventListener('playing', () => { status.textContent = ''; });
video.addEventListener('waiting', () => { status.textContent = 'Memuat...'; });
video.addEventListener('error', () => { status.textContent = 'Video gagal dimuat.'; });
</script>`;
  return `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle}</title>
<style>
*{box-sizing:border-box}
html,body{margin:0;min-height:100%;background:#0c0e11;color:#f2f4f7;font-family:system-ui,sans-serif}
body{min-height:100dvh;display:flex;flex-direction:column}
header{padding:14px 16px 6px}
h1{margin:0;font-size:16px;font-weight:600;line-height:1.35;overflow-wrap:anywhere}
main{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:10px 16px 18px}
video{width:auto;height:auto;max-width:100%;max-height:calc(100dvh - 110px);background:#000}
#status{min-height:22px;padding:0 16px 12px;color:#ffb4a8;font-size:14px;text-align:center}
</style>
</head>
<body>
<header><h1>${safeTitle}</h1></header>
<main><video id="video" width="1280" height="720" controls autoplay playsinline></video></main>
<div id="status" role="status" aria-live="polite"></div>
${script}
</body>
</html>`;
}

async function proxyMedia(req, res, source) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  req.on('aborted', abort);
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  const headers = {};
  if (req.headers.range) headers.Range = req.headers.range;
  let response;
  try {
    response = await withMediaRetry(
      () => mediaRequest(source, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        signal: controller.signal,
      }),
      controller.signal,
    );
  } catch (error) {
    if (!res.headersSent) {
      if (controller.signal.aborted) {
        res.destroy();
      } else {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(`Gagal mengambil media: ${error.message}`);
      }
    }
    return;
  }
  const responseHeaders = { 'cache-control': 'no-store' };
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
    const value = response.headers.get(name);
    if (value) responseHeaders[name] = value;
  }
  if (/\.ts$/i.test(new URL(source).pathname)) responseHeaders['content-type'] = 'video/mp2t';
  res.writeHead(response.status, responseHeaders);
  if (req.method === 'HEAD' || !response.body) {
    res.end();
    return;
  }
  try {
    await pipeline(Readable.fromWeb(response.body), res);
  } catch (error) {
    if (!controller.signal.aborted && !res.destroyed) res.destroy(error);
  }
}

function listenServer(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

async function startPlayerServer(stream, options = {}) {
  const info = options.info || {};
  const source = pickDownloadUrl(stream);
  if (!source) throw new Error('URL stream tidak tersedia');
  const isMp4 = isMp4Url(source);
  if (!isMp4) await loadHlsSource(source);
  const title = [info.vod_name || '', stream.title || stream.collection || ''].filter(Boolean).join(' - ') || 'CinemaID';
  const server = http.createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }
      const requestUrl = new URL(req.url, 'http://localhost');
      if (requestUrl.pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (requestUrl.pathname === '/' || requestUrl.pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(playerHtml(title, !isMp4));
        return;
      }
      if (requestUrl.pathname === '/playlist.m3u8') {
        if (isMp4) throw new Error('Stream ini bukan HLS');
        const data = await loadHlsSource(source);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(rewriteHlsPlaylist(data.text, data.url));
        return;
      }
      if (requestUrl.pathname === '/video.mp4') {
        if (!isMp4) throw new Error('Stream ini bukan MP4');
        await proxyMedia(req, res, source);
        return;
      }
      if (requestUrl.pathname.startsWith('/seg/')) {
        const encoded = requestUrl.pathname.slice('/seg/'.length);
        const target = Buffer.from(encoded, 'base64url').toString('utf8');
        const parsed = new URL(target);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('Protokol media tidak didukung');
        }
        await proxyMedia(req, res, parsed.toString());
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Tidak ditemukan');
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(`Error: ${error.message}`);
      } else if (!res.destroyed) {
        res.destroy(error);
      }
    }
  });
  const host = options.host || '127.0.0.1';
  const basePort = options.port ?? 8787;
  let started = false;
  let lastError = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (basePort + attempt > 65535) break;
    try {
      await listenServer(server, basePort + attempt, host);
      started = true;
      break;
    } catch (error) {
      lastError = error;
      if (error.code !== 'EADDRINUSE') break;
    }
  }
  if (!started) throw lastError || new Error('Gagal memulai server lokal');
  const address = server.address();
  let hostName = address.address;
  if (hostName === '0.0.0.0' || hostName === '::') hostName = '127.0.0.1';
  if (hostName.includes(':') && !hostName.startsWith('[')) hostName = `[${hostName}]`;
  const close = () => new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
  return {
    server,
    title,
    url: `http://${hostName}:${address.port}/`,
    close,
  };
}

async function serveStream(stream, options = {}) {
  const player = await startPlayerServer(stream, options);
  console.log(`Player: ${player.url}`);
  console.log(`Stream: ${player.title}`);
  console.log('Tekan Ctrl+C untuk berhenti.');
  await new Promise((resolve) => {
    const stop = () => {
      player.close().then(resolve);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    player.server.once('close', resolve);
  });
}

function usage() {
  console.log(`Usage:
  node cinemaid.js                                  Mulai aplikasi (terminal)
  node cinemaid.js interactive                      Mulai aplikasi
  node cinemaid.js search <keyword> [--page N] [--json]
  node cinemaid.js suggest <keyword> [--json]
  node cinemaid.js hot [--json]
  node cinemaid.js recommend [--page N] [--json]
  node cinemaid.js categories [--json]
  node cinemaid.js screen <type_id> [--genre NAME] [--year YEAR] [--sort NAME] [--page N] [--json]
  node cinemaid.js channels [--json]
  node cinemaid.js channel <channel_id> [--page N] [--json]
  node cinemaid.js topics [--json]
  node cinemaid.js topic <topic_id> [--pid N] [--page N] [--json]
  node cinemaid.js detail <vod_id> [--audio N] [--json]
  node cinemaid.js play <vod_id> [--episode N] [--audio N] [--json]
  node cinemaid.js download <vod_id> [--episode N] [--audio N] [--out FILE] [--json]
  node cinemaid.js serve <vod_id> [--episode N] [--audio N] [--port N] [--host ADDR]`);
}

async function main() {
  const args = process.argv.slice(2);
  if (!args.length || args[0].toLowerCase() === 'interactive') {
    if (!args.length && !process.stdin.isTTY) {
      usage();
      process.exitCode = 1;
      return;
    }
    await interactive();
    return;
  }

  const command = args[0].toLowerCase();
  const { positional, flags } = parseFlags(args.slice(1));

  if (command === 'help' || command === '--help' || command === '-h') {
    usage();
    return;
  }

  if (command === 'search') {
    const query = positional.join(' ').trim();
    if (!query) throw new Error('Kata kunci wajib diisi');
    const page = numberFlag(flags.page ?? flags.pn, 1);
    const result = await fetchSearchResults(query, page);
    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(`Cari: ${query} | halaman ${page}`);
    printVideoList(result);
    return;
  }

  if (command === 'suggest') {
    const query = positional.join(' ').trim();
    if (!query) throw new Error('Kata kunci wajib diisi');
    const result = await fetchSuggest(query);
    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(`Saran: ${query}`);
    printVideoList(result);
    return;
  }

  if (command === 'hot') {
    const result = await fetchHotSearch();
    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log('Hot search');
    printVideoList(result);
    return;
  }

  if (command === 'recommend' || command === 'related') {
    const page = numberFlag(flags.page ?? flags.pn, 1);
    const result = await fetchRecommend(page);
    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    console.log(`Rekomendasi / terkait | halaman ${page}`);
    printVideoList(result);
    return;
  }

  if (command === 'categories' || command === 'types') {
    const result = await fetchTypes();
    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    renderTypes(result);
    return;
  }

  if (command === 'screen') {
    const typeId = positional[0] || '1';
    if (String(typeId) !== '1' && String(typeId) !== '2') {
      throw new Error('type_id harus 1 (Film) atau 2 (Serial TV)');
    }
    const page = numberFlag(flags.page ?? flags.pn, 1);
    const result = await fetchScreen({
      typeId: Number(typeId),
      genre: flags.genre || flags.type || '',
      year: flags.year || '',
      sort: flags.sort || '',
      page,
    });
    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    const label = typeId === '2' ? 'Serial TV' : 'Film';
    console.log(
      `Kategori: ${label}${flags.genre ? ` | ${flags.genre}` : ''}${flags.year ? ` | ${flags.year}` : ''}${flags.sort ? ` | ${flags.sort}` : ''} | halaman ${page}`,
    );
    printVideoList(result);
    return;
  }

  if (command === 'channels') {
    const result = await fetchChannels();
    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    renderChannels(result);
    return;
  }

  if (command === 'channel') {
    const channelId = positional[0];
    if (!channelId) throw new Error('channel_id wajib diisi');
    const page = numberFlag(flags.page ?? flags.pn, 1);
    const modules = await fetchChannelInfo(channelId, page);
    if (flags.json) {
      console.log(JSON.stringify(modules, null, 2));
      return;
    }
    let channelName = `Channel ${channelId}`;
    const channels = await fetchChannels();
    const found = Array.isArray(channels)
      ? channels.find((channel) => String(channel.id) === String(channelId))
      : null;
    if (found) channelName = found.channel_name;
    printChannelInfo({ id: channelId, channel_name: channelName }, modules);
    return;
  }

  if (command === 'topics') {
    const result = await fetchTopics();
    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    renderTopics(result || {});
    return;
  }

  if (command === 'topic') {
    const topicId = positional[0];
    if (!topicId) throw new Error('topic_id wajib diisi');
    const page = numberFlag(flags.page ?? flags.pn, 1);
    const pid = flags.pid ?? flags.type_pid;
    const data = await fetchTopicVideos(topicId, pid, page);
    if (flags.json) {
      console.log(JSON.stringify(data, null, 2));
      return;
    }
    console.log(`Topik [${data.id ?? topicId}] ${data.name || ''} | halaman ${page}`);
    printVideoList(Array.isArray(data.vod_list) ? data.vod_list : []);
    return;
  }

  if (command === 'detail') {
    const vodId = positional[0];
    if (!vodId) throw new Error('vod_id wajib diisi');
    const info = await fetchVodInfo(vodId, flags.audio);
    if (flags.json) {
      console.log(JSON.stringify(info, null, 2));
      return;
    }
    renderDetail(info);
    return;
  }

  if (command === 'play') {
    const vodId = positional[0];
    if (!vodId) throw new Error('vod_id wajib diisi');
    const info = await fetchVodInfo(vodId, flags.audio);
    const streams = Array.isArray(info.vod_collection) ? info.vod_collection : [];
    if (!streams.length) throw new Error('Stream tidak tersedia');
    if (flags.episode !== undefined) {
      const stream = selectStream(streams, flags.episode);
      if (flags.json) {
        console.log(JSON.stringify({ ...stream, play_url: streamPlayUrl(stream) }, null, 2));
        return;
      }
      console.log(streamPlayUrl(stream));
      return;
    }
    if (flags.json) {
      console.log(
        JSON.stringify(
          {
            id: info.id,
            title: info.vod_name,
            audio_type: info.audio_type,
            streams: streams.map((stream) => ({ ...stream, play_url: streamPlayUrl(stream) })),
          },
          null,
          2,
        ),
      );
      return;
    }
    if (streams.length === 1) {
      console.log(streamPlayUrl(streams[0]));
      return;
    }
    streams.forEach((stream, index) => {
      console.log(`${index + 1}\t${stream.title || stream.collection || index + 1}\t${streamPlayUrl(stream)}`);
    });
    return;
  }

  if (command === 'download' || command === 'dl') {
    const vodId = positional[0];
    if (!vodId) throw new Error('vod_id wajib diisi');
    const info = await fetchVodInfo(vodId, flags.audio);
    const streams = Array.isArray(info.vod_collection) ? info.vod_collection : [];
    if (!streams.length) throw new Error('Stream tidak tersedia');
    let stream;
    if (flags.episode !== undefined) {
      stream = selectStream(streams, flags.episode);
    } else if (streams.length === 1) {
      stream = streams[0];
    } else {
      if (flags.json) {
        console.log(
          JSON.stringify(
            {
              id: info.id,
              title: info.vod_name,
              audio_type: info.audio_type,
              streams,
            },
            null,
            2,
          ),
        );
        return;
      }
      streams.forEach((item, index) => {
        console.log(`${index + 1}\t${item.title || item.collection || index + 1}\t${streamPlayUrl(item)}`);
      });
      console.log('Gunakan --episode N untuk memilih episode.');
      return;
    }
    const output = flags.out || flags.output;
    const result = await downloadStream(stream, {
      info,
      vodId,
      output: typeof output === 'string' ? output : undefined,
      quiet: Boolean(flags.json),
    });
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === 'serve' || command === 'player') {
    const vodId = positional[0];
    if (!vodId) throw new Error('vod_id wajib diisi');
    const info = await fetchVodInfo(vodId, flags.audio);
    const streams = Array.isArray(info.vod_collection) ? info.vod_collection : [];
    if (!streams.length) throw new Error('Stream tidak tersedia');
    let stream;
    if (flags.episode !== undefined) {
      stream = selectStream(streams, flags.episode);
    } else if (streams.length === 1) {
      stream = streams[0];
    } else {
      streams.forEach((item, index) => {
        console.log(`${index + 1}\t${item.title || item.collection || index + 1}`);
      });
      console.log('Gunakan --episode N untuk memilih episode.');
      return;
    }
    let port = 8787;
    if (flags.port !== undefined) {
      port = typeof flags.port === 'string' ? Number(flags.port) : NaN;
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('--port harus 1-65535');
      }
    }
    if (flags.host === true) throw new Error('--host membutuhkan alamat');
    const host = typeof flags.host === 'string' ? flags.host : '127.0.0.1';
    await serveStream(stream, { info, vodId, port, host });
    return;
  }

  usage();
  throw new Error(`Perintah tidak dikenal: ${command}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  BASE_URL,
  initSession,
  fetchHotSearch,
  fetchSuggest,
  fetchRecommend,
  fetchSearchResults,
  fetchTypes,
  fetchScreen,
  fetchChannels,
  fetchChannelInfo,
  fetchTopics,
  fetchTopicVideos,
  fetchVodInfo,
  renderDetail,
  signMediaUrl,
  streamPlayUrl,
  parseHlsPlaylist,
  rewriteHlsPlaylist,
  playerHtml,
  downloadStream,
  startPlayerServer,
  serveStream,
  tuiLayout: {
    displayWidth,
    clipPlain,
    wrapText,
  },
};
