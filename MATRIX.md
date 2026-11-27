# Matriks Persyaratan & Kriteria — u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532

Bounty: Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins. $2, top-3 ($1.00/$0.60/$0.40).
Deadline: 2026-11-28T17:00:00Z (2026-11-29 00:00 WIB). Dibuka 2026-11-25T17:00:00Z.
Harness: pumpfun-replay/v2. Entrypoint: main.ts (Node 22). Modal: 10 SOL.
Escrow: FUNDED (9mm9bKgtLHWH47Bm8Au3BVPtmxHbruwe15gS665zG7fb, $2) → submit BERTANDA TANGAN w37x
(koreksi atas brief slot: form check mensyaratkan entry_message/entry_signature bila hadiah escrowed).

## Kriteria penilaian (competition.yaml resolution.criteria)
1. Ranking = HOURLY SHARPE RATIO, tertinggi dulu. Bukan PnL mentah.
2. Syarat placement: net PnL > 0 SOL sesudah semua fee (mengalahkan hold cash).
3. Guardrails (entries yang gagal berada di bawah SEMUA yang lolos):
   - round trip >= 0,01 SOL pada >= 20 distinct mints (target internal 25+ koin, buffer).
   - max drawdown <= 50% (circuit breaker internal 20%).
   - max 5 open positions; max 16 orders/batch; shorts/leverage dilarang.
4. Harness menjalankan entri 2x; kedua action log HARUS identik byte-for-byte → determinisme mutlak
   (tanpa jam, tanpa random tanpa seed, tanpa set/dict tak berurutan; seed hanya dari hello bila perlu).
5. Jendela final: 6 jam data pump.fun yang direkam house SESUDAH entri ditutup (forward replay).
   Dev window kit: 24 jam src-calib (403.213 slot, 2026-11-02/03) — hanya sampel kalibrasi.
6. Fee: protocol 95 bps + creator 30 bps = 125 bps/sisi; tx fee 105.000 lamports/order
   (base 5.000 + priority 100.000); failed tx 200 bps; slippage cap diputuskan bot (500 bps di prior art).
7. Latency: order diputuskan di batch slot s terisi di s+2 slot.

## Aturan kit / transkrip (RULES.txt)
- Semua yang dijalankan entri harus ada di repo pada commit yang disubmit; tanpa env secret.
- README wajib 3 badge live make.fun (badge.svg + rank.svg + reward.svg repo sendiri) + link bounty;
  About GitHub: website make.fun + topik makefun, ai-agents, bounties, trading.
- LICENSE MIT (2026). Entrypoint main.ts di root.
- Transcript gate: reproduces >= 30% baris terhitung (entrypoint >= 1 baris authored);
  thinking_in_window (semua timestamp sesudah 2026-11-25T17:00:00Z); thinking_revised >= 2 writes;
  thinking_on_task: >= 3 dari 4 istilah (hello, batch, orders, slot); thinking_turns >= 5;
  thinking_priced: >= 1 baris usage Muse; thinking_own_work: jangan salin >20 baris dari entri lain
  (prior art adalah entri KITA SENDIRI — tetap tulis ulang segar di sesi ini, jangan tempel).
- Bundle: --muse-usage, --mcp none, provider meta, effort default; periksa manifest (tanpa sesi pra-buka).
- Submit: unsigned DITOLAK form check (escrowed) → --keypair ~/workspace/makefun/makefun-keypair.json (w37x).
- grade-local: --driver process via cli_run_long.py + python3.13; --stress untuk sebaran.

## Pelajaran relevan (makefun-lessons.md)
- pump-bot: bundle discovery bisa menyeret sesi pra-pembukaan → verifikasi manifest bundle final.
- github-core-clone: skor latihan di instance ringan menyesatkan → ukur pada beban setara final
  (di sini: grade-local dev window + --stress 20 kopi; jangan percaya satu angka dev).
- gta6-01: dev rate bukan proksi peringkat final; yang menentukan konsistensi di medan padat.
- sokoban/tiny-stack: tie-break ukuran tidak berlaku di sini (metrik Sharpe, bukan skor jenuh).
- news-image: dev rate 12 game terlalu berderau untuk menilai revisi kecil — bandingkan dengan SE/interval.

## Strategi Sharpe (beda dari prior art PnL)
Prior art (replay-sprint, Python, scored): confirmed-momentum, initial 0,03 SOL, pyramid +0,05 s.d. 0,20 SOL,
TP +25%, trailing -10%, SL -10%, max hold 1.400 slot. Dev grade-local +0,100003241 SOL, 275 fills/82 koin,
win rate 22,0%, DD 2,2%. Dugaan awal kelemahan untuk Sharpe: pyramid
membesarkan varians; TP +25% jarang tercapai. BUKTI DEV MEMBALIKKAN
DUGAAN INI: Carbon Set A (tanpa pyramid, TP +14%) mencatat Sharpe
-0,543 di grade-local — pyramid + TP +25% justru yang menang di data
ini (lihat bagian Desain baru).
Desain baru = port TypeScript dari mesin confirmed-momentum prior-art
(replay-sprint, Python, TERSKOR +0,100003241 SOL), dengan dua perbaikan
eksekusi yang ditemukan saat kalibrasi grade-local. Carbon Set A
"Fast Flow Harvester" (desain Carbon 2026-11-27, carbon-design.txt)
DIUJI dan DITOLAK oleh data: Sharpe -0,543, PnL -0,078 SOL di dev
(134 fills/67 koin, win rate 17,9%) — stake seragam tanpa pyramid +
exit ketat ternyata kalah dari mesin prior-art. Varian yang disapu
(grade-local, dataset dev yang sama): prior-art-like -0,328; loose
exits -0,538; loose entries -0,593; Carbon Set B -0,641; pyramid +
akselerasi +0,029 (V9, dikunci). TP +20% (-0,086) dan trailing -7%
(-0,029) juga kalah dari V9 — exit yang lebih ketat memotong pemenang
lebih dari ia menyelamatkan pecundang.
1. Stake AWAL 0,03 SOL + PYRAMID +0,05 SOL pada runner (naik >= 2%
   vs harga beli rata-rata, harga di atas buy terakhir, inflow jendela
   positif DAN inflow sesudah buy terakhir positif) sampai total
   0,20 SOL per koin. Pemenang dibesarkan, false start tetap kecil.
   Probe TIDAK pernah pyramid.
2. Exit (prioritas: complete→suppress, flatten breaker, creator-sold,
   SL -10%, max hold 1.400 slot ~5 mnt, TP +25%, trailing -10% dari
   harga TERTINGGI SPOT yang dilacak tiap trade & mark — bukan hanya
   state kurva akhir batch; tanpa pelacakan intra-batch ini pecundang
   merugi ~0,13 SOL lebih banyak di dev).
3. Filter entry prior-art: jendela 180 slot, net inflow >= 0,45 SOL,
   paruh baru > paruh lama atas jendela yang berjangkar di slot create,
   >= 4 pembeli berbeda, harga >= 96% high jendela & >= 90% ATH,
   <= 2,5x harga create, umur 60–5.600 slot, idle <= 45 slot.
   Sampai 5 buy baru per batch.
4. Kontrol drawdown: HANYA circuit breaker 35% ekuitas puncak (halt
   entry/pyramid/probe; exit tetap jalan). Tier de-risk Carbon
   (halving stake & pause) DIBUANG: di dev ia mengecilkan pemenang
   saat drawdown biasa.
5. Diversifikasi: maks 5 posisi, exposure total <= 1,00 SOL; pace
   guardrail target 26 koin atas jadwal linear 100.800 slot (6 jam);
   probe 0,02 SOL (filter entry yang JAUH DILONGGARKAN: inflow 0,15 SOL,
   2 buyer, near-high 90%, ATH 85%, 0,9x-3,0x) bila tertinggal >= 4 koin
   sesudah 12.000 slot.
6. Anggaran kas per batch dilacak lokal (freeCashLamports shim tidak
   mengurangi order yang baru dikirim di batch yang sama — tanpa ini
   bot bisa over-commit dan kena reject).
Hasil grade-local final V16d pasca-perbaikan review Luna + DeepSeek +
Neon + AI Studio Run B (dataset src-calib, 24 jam): Sharpe +0,150,
PnL +0,1772 SOL, 249 fills / 81 koin, win rate 25,9%, max drawdown
2,03%, sortino +0,324, guardrails terpenuhi. Prior-art
Python pada data yang sama: Sharpe +0,089, PnL +0,109 SOL — kini
praktis setara. Pra-perbaikan (V9): Sharpe +0,029, PnL +0,0316 SOL.
Carbon Set A (tanpa pyramid, TP +14%) mencatat Sharpe -0,543 di
grade-local — pyramid + TP +25% justru yang menang di data
ini (lihat bagian Desain baru).

## Edge case (min 10)
1. Koin complete (migrasi) saat posisi terbuka → harness menutup; jangan order lagi (token_complete).
2. Order buy ditolak max_order_size (1% real reserve) → jangan retry membabi buta; catat & lewati.
3. Tx gagal (failed_tx_bps 200) → fee hangus, tanpa token; jangan hitung sebagai posisi.
4. Sell gagal insufficient_tokens (posisi sudah ditutup harness) → abaikan.
5. Batch tanpa event / slot kosong → tidak ada order; jangan pakai jam dinding.
6. Harga create = 0 / reserves 0 → lewati (hindari pembagian nol).
7. Dua batch berurutan dengan harga sama (tape beku) → jangan entry (MAX_IDLE).
8. Koin muncul pertama lewat trade (tanpa CreateEvent) → created_slot null → lewati entry (umur tak diketahui).
9. Cash < reserve minimum (0,005 SOL) → jangan buy; sisakan fee untuk exit.
10. Max hold tercapai bersamaan TP/SL → satu exit saja (jual seluruh token sekali).
11. Pending buy belum terisi saat sinyal exit muncul → jangan jual token yang belum dimiliki.
12. Drawdown breaker aktif → hentikan entry baru; exit posisi yang ada tetap berjalan.
13. Duplicate client_id → shim memberi id unik (o1, o2, ...); jangan buat id sendiri yang bentrok.
14. Replay berakhir (done) saat posisi terbuka → harness flatten; tidak ada aksi.
15. Determinisme: urutan iterasi hanya insertion-ordered Map; tiebreak mint untuk pengurutan kandidat.
