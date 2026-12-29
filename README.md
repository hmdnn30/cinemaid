# CinemaID

Alat Node.js tidak resmi untuk menjelajahi katalog, melihat detail, memutar stream lewat browser lokal, dan mengunduh video (MP4/HLS) dari layanan CinemaID. Ditulis dalam satu file tanpa dependency runtime.

> Untuk penggunaan pribadi dan edukasi. Hormati hak cipta, syarat layanan, dan peraturan yang berlaku.

## Fitur

- Antarmuka terminal penuh warna dengan navigasi keyboard dan tampilan responsif.
- Mode baris perintah berbasis readline untuk stdin non-TTY.
- Pencarian, hot search, rekomendasi, kategori/filter, channel, topik, detail, season, dan pilihan audio.
- Pemutar browser lokal dengan proxy HLS/MP4 dan dukungan `Range`.
- Unduh MP4 dan HLS dengan progress, retry, dan pembersihan file `.part` saat dibatalkan.
- Output JSON untuk seluruh perintah katalog dan detail.
- Tanpa dependency npm; hanya modul bawaan Node.js.

## Kebutuhan

- Node.js 20+ (disarankan 22 atau lebih baru).
- Terminal TTY minimal sekitar 80x24 kolom untuk pengalaman tampilan penuh terbaik.
- Browser modern dan koneksi internet untuk pemutar lokal (HLS.js dimuat dari CDN).

## Instalasi

```bash
git clone https://github.com/hmdnn30/cinemaid.git
cd cinemaid
```

Tidak ada langkah `npm install` karena tidak ada dependency.

## Menjalankan

```bash
# Jalankan di terminal (otomatis memakai tampilan penuh jika stdin/stdout TTY)
node scraper/cinemaid.js
node scraper/cinemaid.js interactive

# Bantuan
node scraper/cinemaid.js --help
```

Jika stdin bukan TTY, gunakan subperintah `interactive` untuk mode baris perintah. Tanpa argumen dan tanpa TTY, program akan menampilkan bantuan.

### Kontrol layar

| Layar | Kontrol |
| --- | --- |
| Menu utama | `↑`/`↓` atau `j`/`k`, `Enter`, pintasan `1`-`7`, `0`/`q`/`Esc` keluar |
| Daftar | `↑`/`↓`, `Enter` buka detail, `n` halaman berikutnya, `p` sebelumnya, `Esc` kembali |
| Detail | `↑`/`↓` pilih episode, `Enter` putar lokal, `d` unduh, `s` season, `a` audio, `Esc` kembali |
| Pemilih | `↑`/`↓`, `Enter` pilih, `Esc` batal |
| Input | `Enter` lanjut, `Esc` batal, `Ctrl+U` hapus |
| Kapan saja | `Ctrl+C` batalkan operasi/keluar; unduhan dibatalkan dan file sementara dibersihkan |

Mode baris perintah memakai nomor menu dan aksi teks. Pada detail, aksi yang tersedia antara lain `p<n>` (URL stream), `l<n>` (putar lokal), `d<n>` (unduh), `s<n>` (season), `a<n>` (audio), dan `b` (kembali).

## Daftar perintah

```bash
# Katalog
node scraper/cinemaid.js hot --json
node scraper/cinemaid.js search "kata kunci" --page 1 --json
node scraper/cinemaid.js suggest "kata kunci" --json
node scraper/cinemaid.js recommend --page 1 --json
node scraper/cinemaid.js categories --json
node scraper/cinemaid.js screen 1 --genre Action --year 2026 --sort Populer --json
node scraper/cinemaid.js channels --json
node scraper/cinemaid.js channel <channel_id> --page 1 --json
node scraper/cinemaid.js topics --json
node scraper/cinemaid.js topic <topic_id> --pid 1 --page 1 --json

# Detail dan stream
node scraper/cinemaid.js detail <vod_id> --json
node scraper/cinemaid.js play <vod_id> --episode 1 --audio 0
node scraper/cinemaid.js play <vod_id> --json

# Unduh (default ke direktori kerja saat ini)
node scraper/cinemaid.js download <vod_id> --episode 1 --out ./video.mp4
node scraper/cinemaid.js download <vod_id> --episode 1 --out ./folder-tujuan/

# Pemutar browser lokal (default http://127.0.0.1:8787/)
node scraper/cinemaid.js serve <vod_id> --episode 1 --port 8787
node scraper/cinemaid.js serve <vod_id> --episode 1 --host 127.0.0.1
```

Catatan:

- Jika serial memiliki banyak episode, sertakan `--episode N`; tanpa itu program menampilkan daftar episode.
- `play` mencetak URL stream bertanda tangan; `serve` menjalankan server lokal dan proxy pemutar.
- `--out` menerima path file atau direktori. Tanpa `--out`, file disimpan di direktori kerja saat ini.
- Port `serve` default `8787`; jika sedang terpakai, server mencoba port berikutnya dan mencetak URL aktual.
- Semua perintah katalog dan detail mendukung `--json`.

## Konfigurasi

Variabel lingkungan opsional:

| Variabel | Fungsi |
| --- | --- |
| `CINEMAID_BASE` | Mengganti base URL API bawaan. |
| `CINEMAID_DEVICE_ID` | Mengganti device ID yang dikirim di header. |
| `CINEMAID_MEDIA_KEY` | Mengganti kunci penandatanganan URL media. |

## Pengujian

```bash
npm test
```

Pengujian mencakup tanda tangan URL media, parsing dan penulisan ulang playlist HLS, unduhan MP4/HLS, pembatalan unduhan beserta pembersihan `.part`, proxy pemutar lokal, pemilihan port, dan utilitas tata letak.

## Struktur

```text
scraper/cinemaid.js    aplikasi, penghubung API, downloader, dan pemutar lokal
tests/cinemaid.test.js pengujian unit dan integrasi
```

## Batasan

- Ini adalah klien tidak resmi; API dapat berubah sewaktu-waktu.
- Kunci penandatanganan media menggunakan nilai hasil pengamatan dan dapat diganti lewat `CINEMAID_MEDIA_KEY` bila berubah.
- HLS terenkripsi dan `EXT-X-BYTERANGE` belum didukung.
- Gunakan hanya untuk konten yang secara sah dapat Anda akses.
