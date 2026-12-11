#!/usr/bin/env python3
"""AWAI-4421: benchmark awai-disk-1 compaction, steady-state space reuse, and before/after regression.

  python3 bench/disk_reclaim.py NEW-BIN BASE-BIN NEW-TEMP-DIR RUNS OUT.jsonl
"""
import json, os, random, shutil, statistics, struct, subprocess, sys, time

NEW = os.path.abspath(sys.argv[1])
BASE = os.path.abspath(sys.argv[2])
W = os.path.realpath(sys.argv[3])
RUNS = int(sys.argv[4])
OUT_JSONL = os.path.abspath(sys.argv[5])

if os.path.exists(W):
    shutil.rmtree(W)
os.mkdir(W)
if os.path.exists(OUT_JSONL):
    os.remove(OUT_JSONL)

KEY = W + '/key'
r = random.Random(20261211)
open(KEY, 'wb').write(r.randbytes(32))


def run(b, *a, **e):
    return subprocess.run([b, *a], capture_output=True, env=dict(os.environ, **e))


def timed(fn):
    t0 = time.perf_counter()
    res = fn()
    return (time.perf_counter() - t0) * 1000.0, res


def log_end(path):
    raw = open(path, 'rb').read()
    did = raw[32:48]
    marks = [
        struct.unpack_from('<q', raw, i * 4096 + 8)[0]
        for i in (1, 2)
        if raw[i * 4096:i * 4096 + 8] == b'AWAIMRK1' and raw[i * 4096 + 32:i * 4096 + 48] == did
    ]
    return max(marks, default=0)


def log_row(row):
    with open(OUT_JSONL, 'a') as f:
        f.write(json.dumps(row) + '\n')


# Prepare synthetic datasets for before/after regression checks
words = [''.join(r.choices('abcdefghijklmnopqrstuvwxyz', k=r.randrange(3, 9))) for _ in range(4000)]
text_dir = W + '/text'
os.mkdir(text_dir)
for i in range(16):
    open(f'{text_dir}/t{i}', 'wb').write((' '.join(r.choices(words, k=650000)).encode() * 2)[:4 << 20])
big_dir = W + '/big'
os.mkdir(big_dir)
open(f'{big_dir}/f', 'wb').write(r.randbytes(64 << 20))

# 1. Regression check: origin/main (BASE) vs AWAI-4421 (NEW), 1 warmup + RUNS alternating runs
reg_rows = {'base': {'big': [], 'text': []}, 'new': {'big': [], 'text': []}}
for run_idx in range(RUNS + 1):
    order = [('base', BASE), ('new', NEW)] if run_idx % 2 == 0 else [('new', NEW), ('base', BASE)]
    for label, bin_path in order:
        for ds_name, ds_dir in (('big', big_dir), ('text', text_dir)):
            img = f'{W}/reg_{label}_{ds_name}'
            out_dir = f'{W}/reg_out'
            if os.path.exists(img): os.remove(img)
            shutil.rmtree(out_dir, ignore_errors=True)
            assert run(bin_path, 'format', img, '160').returncode == 0
            t_save, p1 = timed(lambda: run(bin_path, 'save-dir', img, KEY, ds_dir, '1'))
            assert p1.returncode == 0, p1.stderr
            end_bytes = log_end(img)
            t_again, p2 = timed(lambda: run(bin_path, 'save-dir', img, KEY, ds_dir, '2'))
            assert p2.returncode == 0, p2.stderr
            t_verify, p3 = timed(lambda: run(bin_path, 'verify', img, KEY))
            assert p3.returncode == 0, p3.stderr
            t_restore, p4 = timed(lambda: run(bin_path, 'restore', img, KEY, out_dir))
            assert p4.returncode == 0, p4.stderr
            shutil.rmtree(out_dir, ignore_errors=True)
            os.remove(img)
            row = {
                'section': 'regression',
                'warmup': run_idx == 0,
                'run': run_idx,
                'bin': label,
                'dataset': ds_name,
                'save_ms': round(t_save, 2),
                'again_ms': round(t_again, 2),
                'verify_ms': round(t_verify, 2),
                'restore_ms': round(t_restore, 2),
                'end_bytes': end_bytes,
                'load': round(os.getloadavg()[0], 2),
            }
            log_row(row)
            if run_idx > 0:
                reg_rows[label][ds_name].append(row)

print('=== Regression Check (median ms, 1 warmup + %d runs) ===' % RUNS)
for ds_name in ('big', 'text'):
    for metric in ('save_ms', 'again_ms', 'verify_ms', 'restore_ms'):
        b_med = statistics.median(x[metric] for x in reg_rows['base'][ds_name])
        n_med = statistics.median(x[metric] for x in reg_rows['new'][ds_name])
        delta = (n_med - b_med) / b_med * 100.0 if b_med > 0 else 0.0
        print(f'  {ds_name:4} {metric:10}: base={b_med:6.2f} ms  new={n_med:6.2f} ms  delta={delta:+5.1f}%')
    print(f'  {ds_name:4} end_bytes : base={reg_rows["base"][ds_name][0]["end_bytes"]}  new={reg_rows["new"][ds_name][0]["end_bytes"]}')

# 2. Compaction cost benchmarks (Mode 1 full, Mode 2 evacuation, Prefix-preserving)
m1_times, m2_times, px_times = [], [], []
m1_info, m2_info, px_info = {}, {}, {}

# Pre-build base images for Mode 1, Mode 2, and Prefix-preserving so each timed run starts identically
src_gc = W + '/src_gc'
os.mkdir(src_gc)

# Mode 1 image: 64 MiB disk, 20 MiB dead + 20 MiB live -> E0=40 MiB, L=20 MiB, F=24 MiB >= L
img_m1_tpl = W + '/tpl_m1'
assert run(NEW, 'format', img_m1_tpl, '64').returncode == 0
open(src_gc + '/f', 'wb').write(r.randbytes(20 << 20))
assert run(NEW, 'save-dir', img_m1_tpl, KEY, src_gc, '1', '--remove', AWAI_NO_AUTO_COMPACT='1').returncode == 0
open(src_gc + '/f', 'wb').write(r.randbytes(20 << 20))
assert run(NEW, 'save-dir', img_m1_tpl, KEY, src_gc, '2', '--remove', AWAI_NO_AUTO_COMPACT='1').returncode == 0

# Mode 2 image: 64 MiB disk, Pack 1 = 4 MiB keep + 28 MiB dead (32 MiB), Pack 2 = 24 MiB keep -> E0=56 MiB, L=28 MiB, F=8 MiB < L, evac=4 MiB <= 8 MiB
img_m2_tpl = W + '/tpl_m2'
shutil.rmtree(src_gc); os.mkdir(src_gc)
assert run(NEW, 'format', img_m2_tpl, '64').returncode == 0
open(src_gc + '/k1', 'wb').write(r.randbytes(4 << 20))
open(src_gc + '/d1', 'wb').write(r.randbytes(28 << 20))
assert run(NEW, 'save-dir', img_m2_tpl, KEY, src_gc, '1', '--remove', AWAI_NO_AUTO_COMPACT='1').returncode == 0
os.remove(src_gc + '/d1')
open(src_gc + '/k2', 'wb').write(r.randbytes(24 << 20))
assert run(NEW, 'save-dir', img_m2_tpl, KEY, src_gc, '2', '--remove', AWAI_NO_AUTO_COMPACT='1').returncode == 0

# Prefix-preserving image: 64 MiB disk, 36 MiB cold + 4x 4 MiB hot churn -> E0=52 MiB, suffix=16 MiB -> 4 MiB
img_px_tpl = W + '/tpl_px'
shutil.rmtree(src_gc); os.mkdir(src_gc)
assert run(NEW, 'format', img_px_tpl, '64').returncode == 0
open(src_gc + '/cold', 'wb').write(r.randbytes(36 << 20))
assert run(NEW, 'save-dir', img_px_tpl, KEY, src_gc, '1', '--remove', AWAI_NO_AUTO_COMPACT='1').returncode == 0
for n in range(2, 6):
    open(src_gc + '/hot', 'wb').write(r.randbytes(4 << 20))
    assert run(NEW, 'save-dir', img_px_tpl, KEY, src_gc, str(n), '--remove', AWAI_NO_AUTO_COMPACT='1').returncode == 0

for run_idx in range(RUNS + 1):
    for mode_name, tpl, times_list, info_dict in (
        ('mode1_full_20MiB', img_m1_tpl, m1_times, m1_info),
        ('mode2_evac_28MiB', img_m2_tpl, m2_times, m2_info),
        ('prefix_preserve_36c_4h', img_px_tpl, px_times, px_info),
    ):
        work_img = W + '/gc_run_' + mode_name
        shutil.copy(tpl, work_img)
        before_end = log_end(work_img)
        t_ms, p = timed(lambda: run(NEW, 'compact', work_img, KEY, '1'))
        assert p.returncode == 0, f'{mode_name} failed: {p.stderr}'
        after_end = log_end(work_img)
        os.remove(work_img)
        row = {
            'section': 'compact_cost',
            'warmup': run_idx == 0,
            'run': run_idx,
            'case': mode_name,
            'ms': round(t_ms, 2),
            'before_end': before_end,
            'after_end': after_end,
            'reclaimed_bytes': before_end - after_end,
            'load': round(os.getloadavg()[0], 2),
        }
        log_row(row)
        if run_idx > 0:
            times_list.append(t_ms)
            info_dict.update(before_end=before_end, after_end=after_end, reclaimed=before_end - after_end)

print('\n=== Compaction Cost (median ms, 1 warmup + %d runs) ===' % RUNS)
for mode_name, times_list, info_dict in (
    ('mode1_full_20MiB', m1_times, m1_info),
    ('mode2_evac_28MiB', m2_times, m2_info),
    ('prefix_preserve_36c_4h', px_times, px_info),
):
    med = statistics.median(times_list)
    print(f'  {mode_name:24}: {med:6.1f} ms ({min(times_list):.1f}-{max(times_list):.1f})  '
          f'{info_dict["before_end"]/1e6:.2f} -> {info_dict["after_end"]/1e6:.2f} MB  '
          f'reclaimed={info_dict["reclaimed"]/1e6:.2f} MB')

# 3. Steady-state reuse vs uncompacted growth (20 overwrites)
def run_steady(label, disk_mb, cold_mb, hot_mb, cycles):
    shutil.rmtree(src_gc); os.mkdir(src_gc)
    img_new = W + f'/steady_{label}_new'
    img_old = W + f'/steady_{label}_old'
    assert run(NEW, 'format', img_new, str(disk_mb)).returncode == 0
    assert run(BASE, 'format', img_old, str(disk_mb)).returncode == 0
    if cold_mb > 0:
        open(src_gc + '/cold', 'wb').write(r.randbytes(cold_mb << 20))
        assert run(NEW, 'save-dir', img_new, KEY, src_gc, '1', '--remove').returncode == 0
        assert run(BASE, 'save-dir', img_old, KEY, src_gc, '1', '--remove').returncode == 0
    old_ok, old_fail_at, old_max_end = 0, None, 0
    new_times, new_ends, compact_saves, plain_saves = [], [], [], []
    prev_end = log_end(img_new)
    for c in range(1, cycles + 1):
        open(src_gc + '/hot', 'wb').write(r.randbytes(hot_mb << 20))
        seq = str(c + (1 if cold_mb > 0 else 0))
        t_ms, pn = timed(lambda: run(NEW, 'save-dir', img_new, KEY, src_gc, seq, '--remove'))
        assert pn.returncode == 0, f'steady {label} cycle {c} failed: {pn.stderr}'
        cur_end = log_end(img_new)
        new_times.append(t_ms)
        new_ends.append(cur_end)
        if cur_end <= prev_end:
            compact_saves.append(t_ms)
        else:
            plain_saves.append(t_ms)
        prev_end = cur_end
        if old_fail_at is None:
            po = run(BASE, 'save-dir', img_old, KEY, src_gc, seq, '--remove')
            if po.returncode == 0:
                old_ok += 1
                old_max_end = log_end(img_old)
            else:
                old_fail_at = c
    assert run(BASE, 'verify', img_new, KEY).returncode == 0
    row = {
        'section': 'steady_state',
        'label': label,
        'disk_mb': disk_mb,
        'cold_mb': cold_mb,
        'hot_mb': hot_mb,
        'cycles': cycles,
        'cumulative_mb': cold_mb + cycles * hot_mb,
        'new_completed': cycles,
        'new_peak_end_mb': round(max(new_ends) / 1e6, 2),
        'new_final_end_mb': round(new_ends[-1] / 1e6, 2),
        'plain_save_med_ms': round(statistics.median(plain_saves), 1) if plain_saves else 0,
        'compact_save_med_ms': round(statistics.median(compact_saves), 1) if compact_saves else 0,
        'compact_triggers': len(compact_saves),
        'old_completed': old_ok,
        'old_failed_at_cycle': old_fail_at,
        'old_max_end_mb': round(old_max_end / 1e6, 2),
    }
    log_row(row)
    print(f'\n=== Steady-State {label} ({disk_mb} MiB disk, {cold_mb} MiB cold + {cycles}x{hot_mb} MiB hot = {cold_mb + cycles*hot_mb} MiB written) ===')
    print(f'  origin/main : failed with full disk at cycle {old_fail_at} ({old_ok}/{cycles} succeeded, stuck at {old_max_end/1e6:.1f} MB)')
    print(f'  AWAI-4421   : {cycles}/{cycles} succeeded, peak={max(new_ends)/1e6:.1f} MB, final={new_ends[-1]/1e6:.1f} MB, '
          f'{len(compact_saves)} auto-compactions (plain save med={row["plain_save_med_ms"]} ms, compacting save med={row["compact_save_med_ms"]} ms)')
    os.remove(img_new); os.remove(img_old)

run_steady('cold36_hot4', 64, 36, 4, 20)
run_steady('full_churn_6', 32, 0, 6, 20)

shutil.rmtree(W)
