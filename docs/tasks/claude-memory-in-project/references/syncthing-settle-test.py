#!/usr/bin/env python3
"""Two isolated Syncthing instances: does a one-machine git step right after a move in the pause make
sync-conflicts (vdx 0.82.1), and does waiting until both machines settled on the moved path first avoid them?

  S1 shelve as 0.82.1: rm the older shelf clone + mv the project there on A and B in the pause, resume,
     keepOwn on A at once
  S2 the same, but after the resume: scan the path on both, wait until settled, then keepOwn on A
  S3 a one-machine change of an existing file just before the pause, then mv on both (prepare, 0.82.1)
  S4 the same, with scan + settle before the pause
  S5 the same content written on A and (2 s later) on B in the pause: conflict copy or not?
  S1b keepOwn on A before A's Syncthing has scanned the move (B resumed first) — the order a big folder's rescan gives
  S2b the same order, but A scans and both settle before keepOwn

claude-memory-in-project DL #31 (Syncthing 2.1.6, m3, 2026-12-04): S1 and S2 — no copies (the tiny folder's rescan
beats keepOwn); S1b — 6 conflict copies (.git/index, logs/HEAD, logs/refs/heads/main, refs/heads/main, a.txt, e.txt),
the untracked file and .env back in the clone on both; S2b — none, git status clean on both; S3 — copies of
.git/packed-refs and d.txt; S4 — none; S5 — none.
Run a copy in a scratch directory: it makes origin.git, work/, a/, b/ beside itself — python3 -I run.py
Listens on 127.0.0.1 only; stops both instances at the end.
"""
import json, os, shutil, subprocess, sys, time, urllib.parse, urllib.request

BASE = os.path.dirname(os.path.abspath(__file__))
INST = {
    'A': {'gui': 28384, 'listen': 22101, 'key': 'vdx-sttest-a'},
    'B': {'gui': 28385, 'listen': 22102, 'key': 'vdx-sttest-b'},
}
procs = []
ORIGIN = os.path.join(BASE, 'origin.git')


def api(n, method, path, body=None, timeout=30):
    i = INST[n]
    req = urllib.request.Request(f"http://127.0.0.1:{i['gui']}{path}", method=method,
                                 headers={'X-API-Key': i['key'], 'Content-Type': 'application/json'},
                                 data=None if body is None else json.dumps(body).encode())
    with urllib.request.urlopen(req, timeout=timeout) as r:
        t = r.read()
        return json.loads(t) if t.strip() else None


def sh(cmd, cwd=None):
    r = subprocess.run(cmd, shell=True, cwd=cwd, capture_output=True, text=True,
                       env=dict(os.environ, GIT_AUTHOR_NAME='t', GIT_AUTHOR_EMAIL='t@t', GIT_COMMITTER_NAME='t',
                                GIT_COMMITTER_EMAIL='t@t', GIT_CONFIG_GLOBAL='/dev/null', GIT_CONFIG_NOSYSTEM='1'))
    if r.returncode:
        raise SystemExit(f'failed ({r.returncode}): {cmd}\n{r.stdout}{r.stderr}')
    return r.stdout


def fdir(n):
    return os.path.join(BASE, n.lower(), 'f')


def wait_up(n):
    for _ in range(120):
        try:
            api(n, 'GET', '/rest/system/ping')
            return
        except Exception:
            time.sleep(0.5)
    sys.exit(f'{n} did not start')


def wait_synced(label, timeout=240):
    end = time.time() + timeout
    while time.time() < end:
        ok = True
        for n, other in (('A', 'B'), ('B', 'A')):
            st = api(n, 'GET', '/rest/db/status?folder=f')
            comp = api(n, 'GET', f"/rest/db/completion?folder=f&device={INST[other]['id']}")
            if st['state'] != 'idle' or st['needTotalItems'] != 0 or comp['completion'] < 100:
                ok = False
        if ok:
            time.sleep(4)
            if all(api(n, 'GET', '/rest/db/status?folder=f')['needTotalItems'] == 0 for n in 'AB'):
                return True
        time.sleep(1)
    print(f'[{label}] NOT synced in {timeout}s')
    return False


def settle(rels, label, timeout=300):
    """Scan the paths on both (each call returns once scanned), then wait until each machine has the other's
    index up to its sequence and needs nothing under the paths — twice in a row."""
    t0 = time.time()
    for n in 'AB':
        qs = '&'.join('sub=' + urllib.parse.quote(r) for r in rels)
        t = time.time()
        api(n, 'POST', f'/rest/db/scan?folder=f&{qs}', timeout=600)
        print(f'  [{label}] scan on {n}: {time.time() - t:.1f}s')
    streak = 0
    polls = 0
    while time.time() - t0 < timeout:
        polls += 1
        st = {n: api(n, 'GET', '/rest/db/status?folder=f') for n in 'AB'}
        seq_ok = all((st[x].get('remoteSequence') or {}).get(INST[y]['id'], -1) >= st[y]['sequence']
                     for x, y in (('A', 'B'), ('B', 'A')))
        need = []
        for n in 'AB':
            if st[n]['needTotalItems']:
                body = api(n, 'GET', '/rest/db/need?folder=f&page=1&perpage=100000')
                need += [f"{n}:{i['name']}" for part in ('progress', 'queued', 'rest') for i in body.get(part) or []
                         if any(i['name'] == r or i['name'].startswith(r + '/') for r in rels)]
        if seq_ok and not need:
            streak += 1
            if streak >= 2:
                print(f'  [{label}] settled in {time.time() - t0:.1f}s, {polls} polls')
                return True
        else:
            streak = 0
        time.sleep(2)
    print(f'  [{label}] NOT settled in {timeout}s')
    return False


def pause(on):
    for n in 'AB':
        api(n, 'PATCH', '/rest/config/folders/f', {'paused': on})
    time.sleep(1.5)


def conflicts(sub):
    out = {}
    for n in 'AB':
        root = os.path.join(fdir(n), sub)
        out[n] = sorted(os.path.relpath(os.path.join(dp, x), root)
                        for dp, dn, fn in os.walk(root) for x in fn + dn if 'sync-conflict' in x)
    return out


def report(label, sub, extra=()):
    settle([sub], label + ' final')
    wait_synced(label + ' final')
    d = subprocess.run(['diff', '-rq', '--no-dereference', '-x', 'node_modules', '-x', 'index',
                        os.path.join(fdir('A'), sub), os.path.join(fdir('B'), sub)], capture_output=True, text=True)
    print(f'[{label}] A and B the same (but .git/index, node_modules): {d.returncode == 0} {d.stdout.splitlines()[:6]}')
    c = conflicts(sub)
    print(f'[{label}] conflict copies: A {len(c["A"])} {c["A"][:6]}; B {len(c["B"])} {c["B"][:6]}')
    for n in 'AB':
        root = os.path.join(fdir(n), sub)
        st = sh('git status --porcelain --untracked-files=all 2>/dev/null || true', cwd=root) if os.path.isdir(os.path.join(root, '.git')) else '(no repo)'
        lines = [l for l in st.splitlines() if 'sync-conflict' not in l]
        print(f'   {n}: git status {len(lines)} line(s) {lines[:8]}; ' +
              '; '.join(f'{p}: {"yes" if os.path.lexists(os.path.join(root, p)) else "no"}' for p in extra))


def keep_own(root):
    """keepOwn of vdx 0.82.1, in short: work into a stash, .env beside, rm .env, checkout -B main origin/main."""
    own = os.path.join(os.path.dirname(root), os.path.basename(root) + '.own', 'set')
    os.makedirs(os.path.join(own, 'files'))
    sh("git stash push -q --include-untracked -m 'vdx shelve'", cwd=root)
    sh(f"git bundle create -q '{own}/work.bundle' refs/heads/main refs/stash --not --remotes", cwd=root)
    sh(f"cp -pR .env '{own}/files/.env' && rm -rf .env", cwd=root)
    sh('git checkout -q -B main origin/main && git stash clear', cwd=root)


def make_origin():
    w = os.path.join(BASE, 'work')
    sh(f"git init -q -b main '{w}'")
    open(os.path.join(w, '.gitignore'), 'w').write('.env\nnode_modules/\n')
    for name in ('a.txt', 'keep.txt', 'b.txt'):
        open(os.path.join(w, name), 'w').write(name + ' v1\n' * 50)
    sh('git add -A && git commit -qm c1', cwd=w)
    open(os.path.join(w, 'a.txt'), 'w').write('a v2\n' * 50)
    open(os.path.join(w, 'd.txt'), 'w').write('d\n')
    sh('git add -A && git commit -qm c2', cwd=w)
    sh('git rm -q b.txt', cwd=w)
    open(os.path.join(w, 'e.txt'), 'w').write('e v1\n')
    sh('git add -A && git commit -qm c3', cwd=w)
    sh(f"git clone -q --bare '{w}' '{ORIGIN}'")
    sh('git checkout -q -b side && echo s > s.txt && git add s.txt && git commit -qm c5 && '
       f"git push -q '{ORIGIN}' side", cwd=w)


def make_project(root):
    sh(f"git clone -q '{ORIGIN}' '{root}'")
    open(os.path.join(root, 'e.txt'), 'w').write('e own\n')
    sh('git rm -q keep.txt && git commit -qam c4', cwd=root)
    open(os.path.join(root, 'a.txt'), 'a').write('uncommitted\n')
    open(os.path.join(root, 'u.txt'), 'w').write('untracked\n')
    open(os.path.join(root, '.env'), 'w').write('SECRET=x\n')


def make_old_clone(root):
    sh(f"git clone -q '{ORIGIN}' '{root}' && git reset -q --hard HEAD~2 && "
       "git update-ref refs/remotes/origin/main HEAD", cwd=None) if False else None
    sh(f"git clone -q '{ORIGIN}' '{root}'")
    sh('git reset -q --hard HEAD~2 && git update-ref refs/remotes/origin/main HEAD', cwd=root)


def main():
    for n in 'AB':
        shutil.rmtree(os.path.join(BASE, n.lower()), ignore_errors=True)
        home = os.path.join(BASE, n.lower(), 'home')
        os.makedirs(fdir(n))
        subprocess.run(['syncthing', 'generate', f'--home={home}', '--no-port-probing'], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        INST[n]['id'] = subprocess.run(['syncthing', 'device-id', f'--home={home}'], check=True,
                                       capture_output=True, text=True).stdout.strip()
        p = subprocess.Popen(['syncthing', 'serve', f'--home={home}', '--no-browser', '--no-restart',
                              '--no-upgrade', f"--gui-address=127.0.0.1:{INST[n]['gui']}",
                              f"--gui-apikey={INST[n]['key']}", f"--log-file={home}/log.txt"],
                             env=dict(os.environ, STNOUPGRADE='1'), stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL)
        procs.append(p)
    for n in 'AB':
        wait_up(n)
    print('syncthing', api('A', 'GET', '/rest/system/version')['version'])
    for n, other in (('A', 'B'), ('B', 'A')):
        cfg = api(n, 'GET', '/rest/config')
        cfg['options'].update({'listenAddresses': [f"tcp://127.0.0.1:{INST[n]['listen']}"],
                               'globalAnnounceEnabled': False, 'localAnnounceEnabled': False,
                               'relaysEnabled': False, 'natEnabled': False, 'urAccepted': -1,
                               'crashReportingEnabled': False, 'autoUpgradeIntervalH': 0, 'startBrowser': False})
        # As the real folders: watcher with its default delay, hourly rescans.
        cfg['folders'] = [{'id': 'f', 'label': 'f', 'path': fdir(n), 'type': 'sendreceive',
                           'rescanIntervalS': 3600, 'fsWatcherEnabled': True, 'fsWatcherDelayS': 10,
                           'devices': [{'deviceID': INST[n]['id']}, {'deviceID': INST[other]['id']}]}]
        cfg['devices'] = [d for d in cfg['devices'] if d['deviceID'] == INST[n]['id']] + [{
            'deviceID': INST[other]['id'], 'name': other,
            'addresses': [f"tcp://127.0.0.1:{INST[other]['listen']}"], 'autoAcceptFolders': False}]
        api(n, 'PUT', '/rest/config', cfg)
    for n in 'AB':
        api(n, 'POST', '/rest/db/ignores?folder=f', {'ignore': ['(?d)node_modules']})

    make_origin()
    a = fdir('A')
    for k in (1, 2, 3, 4, 5, 6):
        make_project(os.path.join(a, 'old', f'proj{k}'))
        make_old_clone(os.path.join(a, 'repos', 'h', f'proj{k}'))
    os.makedirs(os.path.join(a, 'desk'))
    api('A', 'POST', '/rest/db/scan?folder=f')
    if not wait_synced('seed'):
        return
    for n in 'AB':
        for k in (1, 2, 5, 6):
            nm = os.path.join(fdir(n), 'old', f'proj{k}', 'node_modules')
            os.makedirs(nm)
            open(os.path.join(nm, 'm.js'), 'w').write('m')
    time.sleep(12)
    wait_synced('seeded')
    st = api('A', 'GET', '/rest/db/status?folder=f')
    print('remoteSequence keys:', list((st.get('remoteSequence') or {}).keys())[:2], 'seq', st['sequence'])

    def shelve_move(k):
        for n in 'AB':
            root = fdir(n)
            shutil.rmtree(os.path.join(root, 'repos', 'h', f'proj{k}'))
            os.rename(os.path.join(root, 'old', f'proj{k}'), os.path.join(root, 'repos', 'h', f'proj{k}'))

    # S1 — keepOwn right after the resume
    pause(True)
    shelve_move(1)
    pause(False)
    keep_own(os.path.join(a, 'repos', 'h', 'proj1'))
    wait_synced('S1')
    report('S1 keepOwn at once', 'repos/h/proj1', ('keep.txt', 'u.txt', '.env'))

    # S2 — settle first
    pause(True)
    shelve_move(2)
    pause(False)
    settle(['repos/h/proj2'], 'S2')
    keep_own(os.path.join(a, 'repos', 'h', 'proj2'))
    wait_synced('S2')
    report('S2 settle, then keepOwn', 'repos/h/proj2', ('keep.txt', 'u.txt', '.env'))

    # S1b — keepOwn on A before A's Syncthing has seen the move (its rescan of a big folder comes later)
    def resume(n):
        api(n, 'PATCH', '/rest/config/folders/f', {'paused': False})
    pause(True)
    shelve_move(5)
    resume('B')
    time.sleep(3)
    keep_own(os.path.join(a, 'repos', 'h', 'proj5'))
    resume('A')
    report('S1b keepOwn before A scanned', 'repos/h/proj5', ('keep.txt', 'u.txt', '.env'))

    # S2b — the same order, but A first scans and both settle
    pause(True)
    shelve_move(6)
    resume('B')
    time.sleep(3)
    resume('A')
    settle(['repos/h/proj6'], 'S2b')
    keep_own(os.path.join(a, 'repos', 'h', 'proj6'))
    report('S2b settle, then keepOwn', 'repos/h/proj6', ('keep.txt', 'u.txt', '.env'))

    # S3 — a change of an existing file on A just before the pause, then mv on both
    def change_and_move(k, settle_first):
        p = os.path.join(a, 'old', f'proj{k}')
        sh(f"git fetch -q --no-tags --no-write-fetch-head '{ORIGIN}' +refs/heads/side:refs/vdx-second-clone/d/heads/side",
           cwd=p)
        sh('git pack-refs --all', cwd=p)  # rewrites packed-refs, an existing file
        open(os.path.join(p, 'd.txt'), 'w').write('d changed on A\n')
        if settle_first:
            settle([f'old/proj{k}'], f'S{k}')
        pause(True)
        for n in 'AB':
            os.rename(os.path.join(fdir(n), 'old', f'proj{k}'), os.path.join(fdir(n), 'desk', f'proj{k}'))
        pause(False)
        wait_synced(f'S{k}')

    change_and_move(3, False)
    report('S3 prepare, no settle', 'desk/proj3', ('.git/refs/vdx-second-clone', 'd.txt'))
    print('   d.txt:', {n: open(os.path.join(fdir(n), 'desk/proj3/d.txt')).read().strip() for n in 'AB'})
    change_and_move(4, True)
    report('S4 prepare, settle', 'desk/proj4', ('d.txt',))
    print('   d.txt:', {n: open(os.path.join(fdir(n), 'desk/proj4/d.txt')).read().strip() for n in 'AB'})
    print('   side ref:', {n: sh('git rev-parse -q --verify refs/vdx-second-clone/d/heads/side || true',
                                 cwd=os.path.join(fdir(n), 'desk/proj4')).strip()[:8] for n in 'AB'})

    # S5 — the same content on both, 2 s apart, in the pause
    pause(True)
    for n in 'AB':
        open(os.path.join(fdir(n), 'desk', 's5.txt'), 'w').write('the same\n')
        time.sleep(2)
    pause(False)
    wait_synced('S5')
    report('S5 same content, other mtime', 'desk', ())
    print('   s5 conflicts:', [x for x in conflicts('desk')['A'] if 's5' in x])


try:
    main()
finally:
    for n in 'AB':
        try:
            api(n, 'POST', '/rest/system/shutdown')
        except Exception:
            pass
    time.sleep(2)
    for p in procs:
        if p.poll() is None:
            p.terminate()
    for p in procs:
        try:
            p.wait(timeout=10)
        except Exception:
            p.kill()
    print('stopped:', [p.poll() for p in procs])
