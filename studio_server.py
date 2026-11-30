#!/usr/bin/env python3
"""Run Box Field Studio on this computer. Press Ctrl+C to stop."""
import argparse
import contextlib
from dataclasses import dataclass
import errno
from fractions import Fraction
from functools import lru_cache
from http.client import HTTPConnection, HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import secrets
import select
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlsplit
import webbrowser

STATIC = Path(__file__).resolve().parent
ASSET_DIR = STATIC / 'assets'
DEMOS = {'1': ASSET_DIR / 'Clifford-source-15s.mp4', 'shark': ASSET_DIR / 'Rekin-ASCII.mp4'}
# Serve only the files used by the editor. Inputs and generated media live outside this tree.
PUBLIC_FILES = (
    'index.html', 'style.css', 'studio.js', 'i18n.js', 'labels.js', 'filters.js', 'tape-editor.js', 'browser-export.js',
    'clip-range.js', 'grading.js', 'grade-panel.js', 'export-orb.js',
    'subject-controls.js', 'subject-timeline.js', 'subject-tracker.js',
    'assets/Clifford-source-15s.mp4', 'assets/Rekin-ASCII.mp4', 'assets/matuzale-rekin.svg',
    'assets/fonts/space-grotesk.woff2', 'assets/fonts/ibm-plex-mono-600.woff2',
    'assets/fonts/ibm-plex-mono-600-ext.woff2', 'assets/fonts/font-licenses.txt',
)
ASSETS = {'/' + name: STATIC / name for name in PUBLIC_FILES}
ASSETS['/'] = STATIC / 'index.html'

MAX_INPUT = 512 * 1024**2
MAX_SUBJECT_TRACK = 128 * 1024**2
MAX_OUTPUT = 1024**3
MAX_SECONDS = 15 * 60
MAX_PIXELS = 64_000_000
VIDEO_SIZES = ('source', 'half', '1920', '1280', '854')
GRADE_RANGES = {'exposure': (-2, 2), 'contrast': (-75, 100), 'saturation': (0, 200),
                'red': (-75, 100), 'green': (-75, 100), 'blue': (-75, 100)}
H264_AAC = ('-c:v', 'libx264', '-threads', '4', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p',
            '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart')
VP9_OPUS = ('-c:v', 'libvpx-vp9', '-threads', '4', '-row-mt', '1', '-deadline', 'realtime', '-cpu-used', '7',
            '-lag-in-frames', '0', '-crf', '30', '-b:v', '0', '-pix_fmt', 'yuv420p',
            '-c:a', 'libopus', '-b:a', '128k', '-ar', '48000')
VIDEO_FORMATS = {'mp4': ('video/mp4', H264_AAC),
                 'webm': ('video/webm', VP9_OPUS),
                 'mov': ('video/quicktime', H264_AAC)}
# An explicit list of self-contained demuxers. The input protocol can access only
# the open upload descriptor. A MOV reference, manifest or network URI cannot open another file.
FORMATS = ','.join(('mov,mp4,m4a,3gp,3g2,mj2', 'matroska,webm', 'avi', 'asf', 'flv', 'mpeg',
                    'mpegts', 'ogg', 'gif', 'apng', 'bmp_pipe', 'jpeg_pipe', 'png_pipe', 'tiff_pipe',
                    'webp_pipe', 'jpegxl_pipe', 'j2k_pipe', 'ppm_pipe', 'pgm_pipe', 'pam_pipe'))
BUSY = threading.BoundedSemaphore(1)
FORMAT_CHECK = threading.Lock()
STOPPING = threading.Event()


ERROR_TEXT = {
    'dependency': (
        'Studio needs {name}. On a Mac, install FFmpeg and Node.js.',
        'Potrzebny jest program {name}. Na Macu zainstaluj FFmpeg i Node.js.'),
    'probe_timeout': (
        'Reading the file header timed out.',
        'Odczyt nagłówka pliku przekroczył czas oczekiwania.'),
    'format': (
        'The format or codec is unsupported, or the file is damaged. Try a PNG or MP4.',
        'Format lub kodek jest nieobsługiwany albo plik jest uszkodzony. Spróbuj pliku PNG lub MP4.'),
    'no_video': (
        'The file has no image or video track.',
        'W pliku nie znaleziono obrazu ani ścieżki wideo.'),
    'dimensions': (
        'The dimensions are invalid or exceed the 64-megapixel limit.',
        'Plik ma nieprawidłowe wymiary lub przekracza limit 64 megapikseli.'),
    'video_dimensions': (
        'Video must be at least two pixels wide and high.',
        'Obie krawędzie filmu muszą mieć co najmniej dwa piksele.'),
    'video_format': (
        'Choose MP4, WebM or MOV for video export.',
        'Wybierz MP4, WebM lub MOV do eksportu wideo.'),
    'video_size': (
        'Choose source, half, 1920, 1280 or 854 for the video size.',
        'Wybierz rozmiar wideo: źródłowy, połowa, 1920, 1280 lub 854.'),
    'video_trim': (
        'Choose an IN point before OUT, within the duration of the video.',
        'Wybierz punkt IN przed OUT, w granicach czasu trwania filmu.'),
    'video_encoder': (
        'This FFmpeg installation cannot encode video and audio in {format}. Choose another format.',
        'Ta instalacja FFmpeg nie może zakodować obrazu i dźwięku w formacie {format}. Wybierz inny format.'),
    'duration': (
        'A video can be up to 15 minutes long.',
        'Maksymalna długość jednego filmu to 15 minut.'),
    'parameter': (
        'Invalid value for {name}.',
        'Nieprawidłowa wartość parametru {name}.'),
    'export_timeout': (
        'The export timed out. Choose a shorter clip.',
        'Przekroczono czas eksportu. Wybierz krótszy klip.'),
    'output_size': (
        'The output file exceeds the 1 GiB limit.',
        'Gotowy plik przekroczył limit 1 GiB.'),
    'processing': (
        'Studio could not process the image or video. Check the codec and duration.',
        'Nie udało się przetworzyć obrazu lub wideo. Sprawdź kodek i długość pliku.'),
    'preset': (
        'Unknown filter variant or palette.',
        'Nieznany wariant filtra lub paleta.'),
    'shape': (
        'Choose a square, circle, diamond or hexagon.',
        'Wybierz kwadrat, koło, romb lub sześciokąt.'),
    'colors': (
        'Use 1 to 12 comma-separated RRGGBB colours.',
        'Podaj od 1 do 12 kolorów RRGGBB oddzielonych przecinkami.'),
    'host': (
        'Invalid server address.',
        'Nieprawidłowy adres serwera.'),
    'not_found': (
        'File not found.',
        'Nie znaleziono pliku.'),
    'origin': (
        'Open the app from the local Studio window.',
        'Otwórz aplikację z lokalnego okna Studia.'),
    'operation': (
        'Unknown operation.',
        'Nieznana operacja.'),
    'busy': (
        'Another conversion or export is running. Wait for it to finish.',
        'Trwa inna konwersja lub eksport. Poczekaj na zakończenie.'),
    'content_length': (
        'The request must specify one valid file size.',
        'Brak jednoznacznej długości pliku.'),
    'input_size': (
        'A file can be up to 512 MiB.',
        'Maksymalna wielkość pliku to 512 MiB.'),
    'demo': (
        'The demo clip is unavailable or the request includes an extra file.',
        'Klip demonstracyjny jest niedostępny lub żądanie zawiera dodatkowy plik.'),
    'empty': (
        'Choose an image or video file.',
        'Wybierz plik ze zdjęciem lub filmem.'),
    'metadata': (
        'Invalid request parameters or file metadata.',
        'Nieprawidłowe parametry operacji lub metadane pliku.'),
    'filesystem': (
        'Studio could not process the file. Check your free disk space and FFmpeg installation.',
        'Nie udało się przetworzyć pliku. Sprawdź miejsce na dysku i instalację FFmpeg.'),
}


def preferred_language(header):
    best, language = 0., 'en'
    for option in (header or '').lower().split(','):
        tag, _, weight = option.strip().partition(';')
        base = tag.strip().split('-', 1)[0]
        if base not in ('en', 'pl'):
            continue
        try:
            quality = float(weight.strip()[2:]) if weight.strip().startswith('q=') else 1.
        except ValueError:
            continue
        if best < quality <= 1.:
            best, language = quality, base
    return language


class StudioError(Exception):
    def __init__(self, code, status=422, **details):
        super().__init__(code)
        self.code = code
        self.status = status
        self.details = details


def executable(name):
    result = shutil.which(name)
    if result:
        return result
    candidates = [Path('/opt/homebrew/bin') / name, Path('/usr/local/bin') / name]
    for candidate in candidates:
        if os.access(candidate, os.X_OK):
            return str(candidate)
    if name == 'ffmpeg':
        try:
            import imageio_ffmpeg
            return imageio_ffmpeg.get_ffmpeg_exe()
        except (ImportError, RuntimeError):
            pass
    raise StudioError('dependency', 503, name=name)


def input_args(fd):
    return ['-protocol_whitelist', 'fd', '-format_whitelist', FORMATS, '-max_pixels', str(MAX_PIXELS),
            '-fd', str(fd), '-i', 'fd:']


@lru_cache(maxsize=2)
def working_video_formats(ffmpeg, ffprobe):
    """Try the actual encoder, audio encoder and muxer together once per tool installation."""
    supported = []
    with tempfile.TemporaryDirectory(prefix='box-field-formats-') as folder, tempfile.TemporaryFile() as audio:
        audio.write(bytes(2 * 9600))   # 0.2 s of mono signed 16-bit PCM at 48 kHz.
        for name, (_, options) in VIDEO_FORMATS.items():
            audio.seek(0)
            out = Path(folder) / ('sample.' + name)
            cmd = [ffmpeg, '-nostdin', '-v', 'error',
                   '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '16x16', '-framerate', '10', '-i', 'pipe:0',
                   '-f', 's16le', '-ar', '48000', '-ac', '1', '-protocol_whitelist', 'fd',
                   '-fd', str(audio.fileno()), '-i', 'fd:', '-map', '0:v', '-map', '1:a', *options,
                   '-f', name, str(out)]
            try:
                subprocess.run(cmd, input=bytes(2 * 16 * 16 * 3), stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, pass_fds=(audio.fileno(),), check=True, timeout=8)
                with out.open('rb') as movie:
                    probe_cmd = [ffprobe, '-v', 'error', '-show_entries', 'stream=codec_type',
                                 '-of', 'csv=p=0', *input_args(movie.fileno())]
                    streams = subprocess.run(probe_cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                             pass_fds=(movie.fileno(),), timeout=8, check=True).stdout.splitlines()
                if {b'video', b'audio'} <= set(streams):
                    supported.append(name)
            except (OSError, subprocess.SubprocessError):
                continue
    return tuple(supported)


def api_video_formats():
    try:
        executable('node')
        return video_formats(executable('ffmpeg'))
    except (StudioError, OSError):
        return ()


def video_formats(ffmpeg):
    # Concurrent tabs should share the same initial FFmpeg probe.
    with FORMAT_CHECK:
        return working_video_formats(ffmpeg, executable('ffprobe'))


@dataclass(frozen=True)
class Media:
    width: int
    height: int
    rate: Fraction
    still: bool
    duration: float
    video_index: int
    source_width: int
    source_height: int
    video_offset_us: int = 0


def video_dimensions(width, height, size):
    if min(width, height) < 2:
        raise StudioError('video_dimensions')
    limit = 1920 if size in ('source', 'half') else int(size)
    scale = min(1., limit / max(width, height))
    if size == 'half':
        scale *= .5
    def even(side):
        return max(2, min(2 * (side // 2), 2 * math.floor(side * scale / 2 + .5)))
    return even(width), even(height)


def probe(path, size='source'):
    with path.open('rb') as f:
        cmd = [executable('ffprobe'), '-v', 'error', '-show_entries',
               'stream=index,codec_type,width,height,avg_frame_rate,r_frame_rate,sample_aspect_ratio,duration,start_time,nb_frames:'
               'stream_disposition=attached_pic:stream_side_data=rotation:format=format_name,duration,start_time:format_tags=major_brand',
               '-of', 'json', *input_args(f.fileno())]
        try:
            result = subprocess.run(cmd, capture_output=True, pass_fds=(f.fileno(),), timeout=25)
        except subprocess.TimeoutExpired:
            raise StudioError('probe_timeout') from None
    if result.returncode:
        raise StudioError('format')
    data = json.loads(result.stdout)
    stream = next((s for s in data.get('streams', []) if s.get('codec_type') == 'video'
                   and not s.get('disposition', {}).get('attached_pic')), None)
    if not stream:
        raise StudioError('no_video')
    width, height = int(stream.get('width', 0)), int(stream.get('height', 0))
    if not (0 < width * height <= MAX_PIXELS):
        raise StudioError('dimensions')
    try:
        aspect = Fraction(stream.get('sample_aspect_ratio', '1:1').replace(':', '/'))
        if not 0 < aspect <= 128:
            raise ValueError
    except (ValueError, ZeroDivisionError):
        aspect = Fraction(1)
    width = float(width * aspect)
    for side in stream.get('side_data_list', []):
        if round(side.get('rotation', 0) / 90) % 2:
            width, height = height, width
            break
    fmt = data.get('format', {})
    duration = 0.
    for value in (stream.get('duration'), fmt.get('duration')):
        try:
            candidate = float(value)
            if math.isfinite(candidate) and candidate > 0:
                duration = candidate
                break
        except (ValueError, TypeError):
            continue
    if duration > MAX_SECONDS:
        raise StudioError('duration', 413)
    kind = fmt.get('format_name', '')
    image_brand = fmt.get('tags', {}).get('major_brand', '') in ('heic', 'heix', 'heim', 'heis', 'mif1', 'avif')
    still = (kind.endswith('_pipe') or (image_brand and stream.get('nb_frames', '1') == '1')
             or (kind in ('gif', 'apng') and stream.get('nb_frames') == '1')
             or (kind == 'gif' and not duration))
    for value in (stream.get('avg_frame_rate'), stream.get('r_frame_rate'), '30'):
        try:
            rate = Fraction(value)
            if rate > 0:
                break
        except (TypeError, ValueError, ZeroDivisionError):
            continue
    rate = min(rate, Fraction(60))
    source_width, source_height = math.floor(width + .5), math.floor(height + .5)
    if still:
        scale = min(1., 1920 / max(width, height))
        width, height = max(1, round(width * scale)), max(1, round(height * scale))
    else:
        width, height = video_dimensions(source_width, source_height, size)
    # Without -copyts FFmpeg subtracts the container start time from both tracks.
    # IN/OUT are relative to the first displayed video frame.
    try:
        video_offset_us = round((float(stream['start_time']) - float(fmt['start_time'])) * 1_000_000)
    except (KeyError, TypeError, ValueError, OverflowError):
        video_offset_us = 0
    return Media(width, height, rate, still, duration, stream['index'], source_width, source_height, video_offset_us)


def number(text, low, high, name):
    try:
        x = float(text)
    except (TypeError, ValueError):
        x = math.nan
    if not math.isfinite(x) or not low <= x <= high:
        raise StudioError('parameter', 400, name=name)
    return x


def parse_grade(text):
    if text is None:
        return None
    try:
        if len(text) > 512:
            raise ValueError
        values = json.loads(text)
        if not isinstance(values, dict) or not values.keys() <= GRADE_RANGES.keys():
            raise ValueError
        for key, value in values.items():
            low, high = GRADE_RANGES[key]
            if type(value) not in (int, float) or not low <= value <= high:
                raise ValueError
    except (TypeError, ValueError):
        raise StudioError('parameter', 400, name='grade') from None
    return values


@dataclass(frozen=True)
class ClipRange:
    start_us: int
    end_us: int

    @property
    def duration_us(self):
        return self.end_us - self.start_us


def clip_range(params, m, duration):
    if 'start' not in params and 'end' not in params:
        return None
    try:
        start = float(params.get('start', 0))
        end = float(params.get('end', duration))
        if m.still or not 0 <= start < end <= duration:
            raise ValueError
        start_us, end_us = round(start * 1_000_000), round(end * 1_000_000)
        if start_us == end_us:
            raise ValueError
    except (TypeError, ValueError, OverflowError):
        raise StudioError('video_trim', 400) from None
    return ClipRange(start_us, end_us)


def trim_filters(clip, rate):
    # Sample the picture visible at IN, then keep the source frame grid up to OUT.
    # The clock must represent NTSC frame boundaries without rounding them up
    # to the next frame. FFmpeg time bases use signed 32-bit denominators.
    clock = math.lcm(1_000_000, rate.numerator)
    if clock > 2_147_483_647:
        clock = rate.numerator * max(1, 1_000_000 // rate.numerator)
    first = math.floor(Fraction(clip.start_us, 1_000_000) * rate)
    stop = math.ceil(Fraction(clip.end_us, 1_000_000) * rate)
    grid_start = int(first * clock / rate)
    start = round(Fraction(clip.start_us * clock, 1_000_000))
    shift = fr'if(lte(PTS-STARTPTS\,{start})\,{start}\,{grid_start})'
    source = (f'settb=1/{clock},setpts=PTS-STARTPTS-{shift},'
              f'fps={rate}:start_time=0:round=up:eof_action=pass,trim=end_frame={stop-first}')

    # Raw RGBA between FFmpeg and Node has no timestamps. After encoding, put
    # the first and last partial frames back on the original presentation clock.
    phase = f'round({start-grid_start}/{clock}/TB)'
    pts = fr'max(0\,PTS-{phase})'
    first_duration = fr'DURATION-if(eq(N\,0)\,{phase}\,0)'
    remaining = f'round({clip.duration_us}/1000000/TB)-{pts}'
    packets = fr'setts=pts={pts}:dts={pts}:duration=max(1\,min({first_duration}\,{remaining}))'
    return source, packets


def save_args(m, out):
    if m.still:
        return ['-an', '-frames:v', '1', '-pix_fmt', 'rgba', '-c:v', 'png', '-threads', '2', '-update', '1', str(out)]
    name = out.suffix[1:]
    return [*VIDEO_FORMATS[name][1], '-f', name, str(out)]


def stop_processes(processes):
    for p in processes:
        if p.poll() is None:
            p.terminate()
    for p in processes:
        try:
            p.wait(timeout=2)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()


def watch(processes, out, connected):
    begin = time.monotonic()
    while any(p.poll() is None for p in processes):
        if STOPPING.is_set() or not connected():
            raise ConnectionAbortedError
        if time.monotonic() - begin > 30 * 60:
            raise StudioError('export_timeout')
        if out.exists() and out.stat().st_size > MAX_OUTPUT:
            raise StudioError('output_size', 413)
        if any(p.poll() not in (None, 0) for p in processes):
            break
        time.sleep(.12)
    if any(p.poll() != 0 for p in processes) or not out.is_file() or not out.stat().st_size:
        raise StudioError('processing')
    if out.stat().st_size > MAX_OUTPUT:
        raise StudioError('output_size', 413)


def measure_duration(path, folder, m, connected):
    # Live Matroska files can omit all duration metadata. Measure their video
    # clock once, stopping at the same 15-minute limit used for other uploads.
    progress = folder / 'duration.txt'
    with path.open('rb') as source, progress.open('wb') as log:
        cmd = [executable('ffmpeg'), '-nostdin', '-loglevel', 'error', '-filter_threads', '2',
               *input_args(source.fileno()), '-map', f'0:{m.video_index}', '-an',
               '-vf', f'setpts=PTS-STARTPTS,fps={m.rate}:start_time=0:eof_action=pass',
               '-t', str(MAX_SECONDS + 1), '-progress', 'pipe:1', '-nostats', '-f', 'null', '-']
        proc = subprocess.Popen(cmd, pass_fds=(source.fileno(),), stdout=log, stderr=subprocess.DEVNULL, cwd=folder)
        try:
            watch([proc], progress, connected)
        finally:
            stop_processes([proc])
    values = re.findall(rb'^out_time_us=(\d+)$', progress.read_bytes(), re.MULTILINE)
    if not values:
        raise StudioError('processing')
    duration = int(values[-1]) / 1_000_000
    if duration > MAX_SECONDS:
        raise StudioError('duration', 413)
    return duration


def process(path, folder, params, render, connected, media=None, subject_track=None):
    variant = params.get('variant', 'merged')
    shape = params.get('shape', 'square')
    number_mode = params.get('numberMode', 'hybrid')
    shadow_cleanup = params.get('shadowCleanup', '50')
    palette = params.get('palette', 'source' if variant == 'classic' else 'reference')
    colors = params.get('colors')
    file_format = params.get('format', 'mp4') if render else 'mp4'
    size = params.get('size', 'source') if render else 'source'
    grade = parse_grade(params.get('grade')) if render else None
    if render:
        if file_format not in VIDEO_FORMATS:
            raise StudioError('video_format', 400)
        if size not in VIDEO_SIZES:
            raise StudioError('video_size', 400)
        if variant not in ('classic','merged') or palette not in ('source','reference','custom'):
            raise StudioError('preset', 400)
        if shape not in ('square', 'circle', 'diamond', 'hexagon'):
            raise StudioError('shape', 400)
        if number_mode not in ('hybrid', 'always', 'off'):
            raise StudioError('parameter', 400, name='numberMode')
        if not re.fullmatch(r'(?:[0-9]{1,2}|100)', shadow_cleanup):
            raise StudioError('parameter', 400, name='shadowCleanup')
        if (palette == 'custom' or colors is not None) and not re.fullmatch(r'[0-9A-Fa-f]{6}(?:,[0-9A-Fa-f]{6}){0,11}', colors or ''):
            raise StudioError('colors', 400)
    background = params.get('subjectBackground')
    if (subject_track and background not in ('keep', 'hide')) or (background is not None and not subject_track):
        raise StudioError('parameter', 400, name='subjectBackground')
    m = media or probe(path, size)
    clip = None
    if render and ('start' in params or 'end' in params):
        duration = m.duration
        if not duration and not m.still:
            duration = measure_duration(path, folder, m, connected)
        clip = clip_range(params, m, duration)
    timing = ''
    if not m.still:
        timing = f'setpts=PTS-STARTPTS,fps={m.rate}:start_time=0:eof_action=pass'
    if clip:
        timing, packet_filter = trim_filters(clip, m.rate)
    source_filter = (timing + ',' if timing else '') + f'scale={m.width}:{m.height}:flags=lanczos,setsar=1'
    out = folder / ('wynik.png' if m.still else 'wynik.' + file_format)
    opacity = number(params.get('opacity', '1'), 0, 1, 'opacity') if render else 0.
    ffmpeg = executable('ffmpeg')
    if not m.still and file_format not in video_formats(ffmpeg):
        raise StudioError('video_encoder', 503, format=file_format.upper())
    if m.still:
        with path.open('rb') as media:
            header = media.read(32)
        if header[4:8] == b'ftyp' and any(code in header[8:] for code in (b'heic', b'heix', b'mif1')):
            # Some ffmpeg distributions cannot decode Apple's HEIC item structure.
            decoder = Path(executable('ffprobe')).with_name('ffmpeg')
            if os.access(decoder, os.X_OK):
                ffmpeg = str(decoder)
    ff = [ffmpeg, '-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-filter_threads','2',
          '-filter_complex_threads','2']
    processes = []
    with contextlib.ExitStack() as stack:
        stack.callback(stop_processes, processes)
        def source():
            f = stack.enter_context(path.open('rb'))
            return input_args(f.fileno()), (f.fileno(),)
        def start(cmd, **kw):
            p = subprocess.Popen(cmd, cwd=folder, stderr=subprocess.DEVNULL, **kw)
            processes.append(p)
            return p
        source_args, fds = source()
        in_pipe = None
        if not render or (opacity == 0 and not subject_track):
            cmd = [*ff, *source_args]
            cmd += ['-vf', source_filter]
            video, audio_input = f'0:{m.video_index}', 0
        else:
            canonical_pitch = number(params.get('pitch','24'), 3, 192, 'pitch')
            pitch = max(4., canonical_pitch * max(m.width, m.height)/1920)
            threshold = params.get('lumaKey','off')
            if threshold.lower() not in ('', 'null','off','none'):
                threshold = str(number(threshold,0,1,'lumaKey'))
            else:
                threshold = 'off'
            cols, rows = math.ceil(m.width/pitch), math.ceil(m.height/pitch)
            grid = source_filter + f',scale={cols}:{rows}:flags=area,format=rgba'
            decoder_filter = source_filter + ',format=rgba' if subject_track else grid
            dec = start([*ff, *source_args, '-map', f'0:{m.video_index}', '-vf', decoder_filter, '-an',
                         '-frames:v', '1' if m.still else str(math.ceil(MAX_SECONDS*float(m.rate))+1),
                         '-f','rawvideo','-pix_fmt','rgba','-threads','1','pipe:1'],
                        pass_fds=fds, stdout=subprocess.PIPE)
            subject_args = []
            if subject_track:
                start_us = clip.start_us if clip else 0
                first_frame = math.floor(Fraction(start_us, 1_000_000) * m.rate)
                subject_args = ['--subjectTrack', str(subject_track), '--subjectBackground', background,
                                '--opacity', str(opacity), '--start', str(start_us / 1_000_000), '--firstFrame', str(first_frame)]
            renderer = start([executable('node'), str(STATIC/'render.cjs'), '--width',str(m.width),
                              '--height',str(m.height), '--fps',str(float(m.rate)), '--pitch',str(pitch),
                              '--variant',variant, '--shape',shape, '--lumaKey',threshold, '--palette',palette,
                              '--numberMode', number_mode, '--shadowCleanup', shadow_cleanup,
                              *(['--grade', json.dumps(grade)] if grade else []),
                              *(['--colors', colors] if palette == 'custom' else []), *subject_args],
                              stdin=dec.stdout, stdout=subprocess.PIPE)
            dec.stdout.close()
            cmd = [*ff, '-f','rawvideo','-pixel_format','rgba','-video_size',f'{m.width}x{m.height}',
                   '-framerate', str(m.rate), '-i','pipe:0']
            in_pipe = renderer.stdout
            video, audio_input = '0:v', 1
            fds = ()
            if opacity < 1 or not m.still:
                second_args, fds = source()
                cmd += second_args
            if opacity < 1 and not subject_track:
                blend = (f'[1:{m.video_index}]{source_filter},format=gbrap[original];'
                         f'[0:v]format=gbrap[effect];[effect][original]blend=all_mode=normal:'
                         f'all_opacity={opacity}:shortest=1[base]')
                cmd += ['-filter_complex', blend]
                video = '[base]'
        cmd += ['-map',video]
        if not m.still:
            cmd += ['-map',f'{audio_input}:a:0?']
        if clip:
            audio_start = clip.start_us + m.video_offset_us
            audio_end = clip.end_us + m.video_offset_us
            cmd += ['-af', f'atrim=start={audio_start}us:end={audio_end}us,'
                           f'asetpts=PTS-({audio_start}/1000000)/TB,aresample=first_pts=0']
            cmd += ['-bf', '0', '-fps_mode:v', 'passthrough', '-enc_time_base:v', '1:1000000',
                    '-bsf:v', packet_filter]
            if file_format == 'webm' and clip.duration_us < 20_000:
                cmd += ['-frame_duration', '5']
        start([*cmd, *save_args(m,out)], stdin=in_pipe, pass_fds=fds)
        if in_pipe is not None:
            in_pipe.close()
        watch(processes, out, connected)
    if not m.still and not m.duration:
        probe(out)   # Containers without duration metadata are checked again after encoding.
    return out


class LocalServer(ThreadingHTTPServer):
    daemon_threads = False
    allow_reuse_address = True


class Handler(BaseHTTPRequestHandler):
    # The launcher uses this revision to recognize the running helper's capabilities.
    server_version = 'BoxFieldStudio/5'

    def log_message(self, *_):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(60)

    def host_allowed(self):
        return self.headers.get_all('Host') == [self.server.address]

    def reply(self, code, kind, size, more=None):
        self.send_response(code)
        self.send_header('Content-Type', kind)
        self.send_header('Content-Length', str(size))
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Cache-Control','no-store')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Cross-Origin-Resource-Policy','same-origin')
        self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self'; "
                         "style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; "
                         "media-src 'self' blob: data:; "
                         "connect-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
        for name, value in (more or {}).items():
            self.send_header(name, value)
        self.end_headers()

    def error(self, status, code, **details):
        language = preferred_language(self.headers.get('Accept-Language'))
        en, pl = ERROR_TEXT[code]
        messages = {'en': en.format(**details), 'pl': pl.format(**details)}
        self.message(status, {'error': messages[language], 'code': code, 'messages': messages},
                     {'Content-Language': language, 'Vary': 'Accept-Language'})

    def message(self, code, value, headers=None):
        data = json.dumps(value,ensure_ascii=False).encode()
        self.reply(code,'application/json; charset=utf-8',len(data),headers)
        if self.command != 'HEAD':
            self.wfile.write(data)

    def deliver(self, path, downloadable=False, extra_headers=None):
        size = path.stat().st_size
        start, end = 0, size-1
        more = {'Accept-Ranges':'bytes', **(extra_headers or {})}
        code = 200
        rng = self.headers.get('Range')
        if not downloadable and rng:
            match = re.fullmatch(r'bytes=([0-9]{0,14})-([0-9]{0,14})',rng)
            if match and any(match.groups()):
                a,b = match.groups()
                if a:
                    start=int(a)
                    end=min(end,int(b)) if b else end
                else:
                    start=max(0,size-int(b))
            else:
                start=size
            if not 0 <= start <= end < size:
                self.reply(416, 'text/plain', 0, {'Content-Range': f'bytes */{size}'})
                return
            more['Content-Range']=f'bytes {start}-{end}/{size}'
            code=206
        if downloadable:
            more['Content-Disposition']=f'attachment; filename="Box-Field{path.suffix}"'
        kind = mimetypes.guess_type(path.name)[0] or 'application/octet-stream'
        if downloadable and path.suffix[1:] in VIDEO_FORMATS:
            kind = VIDEO_FORMATS[path.suffix[1:]][0]
        self.reply(code, kind,end-start+1,more)
        if self.command != 'HEAD':
            with path.open('rb') as source:
                source.seek(start)
                remaining=end-start+1
                while remaining:
                    data=source.read(min(1024**2,remaining))
                    if not data:
                        break
                    self.wfile.write(data)
                    remaining-=len(data)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        if not self.host_allowed():
            return self.error(403, 'host')
        path = urlsplit(self.path).path
        if path == '/api-info':
            return self.message(200, {'token': self.server.token, 'apiVersion': 2,
                                      'videoFormats': api_video_formats(), 'videoSizes': VIDEO_SIZES,
                                      'videoTrim': True, 'videoGrade': True, 'videoNumberMode': True,
                                      'videoShadowCleanup': True, 'videoSubject': True})
        if path in ASSETS and ASSETS[path].is_file():
            try:
                return self.deliver(ASSETS[path])
            except (BrokenPipeError, ConnectionResetError):
                return
        self.error(404, 'not_found')

    def connected(self):
        if not select.select([self.connection], [], [], 0)[0]:
            return True
        try:
            return bool(self.connection.recv(1,socket.MSG_PEEK))
        except OSError:
            return False

    def receive(self, path, length, prefix=b''):
        with path.open('xb') as f:
            f.write(prefix)
            while length:
                if STOPPING.is_set():
                    raise ConnectionAbortedError
                chunk = self.rfile.read(min(length, 1024**2))
                if not chunk:
                    raise ConnectionAbortedError
                f.write(chunk)
                length -= len(chunk)

    def receive_subject_track(self, path, length):
        header = self.rfile.read(12)
        width, height, count = [int.from_bytes(header[i:i+4], 'little') for i in (0, 4, 8)]
        if (len(header) != 12 or not 1 <= width <= 320 or not 1 <= height <= 320 or not 1 <= count <= 6000
                or length != 12 + count * (8 + (width * height + 1) // 2)):
            raise StudioError('parameter', 400, name='subject track')
        self.receive(path, length - 12, header)

    def do_POST(self):
        uri = urlsplit(self.path)
        if (not self.host_allowed() or self.headers.get_all('Origin') != [self.server.origin]
                or len(self.headers.get_all('X-Studio-Token', [])) != 1
                or not secrets.compare_digest(self.headers.get('X-Studio-Token','').encode(), self.server.token.encode())):
            return self.error(403, 'origin')
        if uri.path not in ('/convert','/render'):
            return self.error(404, 'operation')
        if not BUSY.acquire(timeout=.4):
            return self.error(429, 'busy')
        try:
            fields = parse_qs(uri.query, keep_blank_values=True, max_num_fields=17)
            if uri.path == '/render':
                for option in ('grade', 'numberMode', 'shadowCleanup', 'subjectBackground'):
                    if len(fields.get(option, [])) > 1:
                        raise StudioError('parameter', 400, name=option)
            params = {k:v[0] for k,v in fields.items()}
            lengths = self.headers.get_all('Content-Length',[])
            if len(lengths) != 1 or not re.fullmatch(r'[0-9]{1,14}',lengths[0]) or self.headers.get('Transfer-Encoding'):
                raise StudioError('content_length',411)
            length = int(lengths[0])
            subject_headers = self.headers.get_all('X-Studio-Subject-Length', [])
            subject_length = 0
            if subject_headers:
                if (uri.path != '/render' or len(subject_headers) != 1 or not re.fullmatch(r'[0-9]{1,9}', subject_headers[0])):
                    raise StudioError('parameter', 400, name='subject track')
                subject_length = int(subject_headers[0])
                if not 12 <= subject_length <= min(length, MAX_SUBJECT_TRACK):
                    raise StudioError('parameter', 400, name='subject track')
                length -= subject_length
            background = params.get('subjectBackground')
            if (subject_length and background not in ('keep', 'hide')) or (background is not None and not subject_length):
                raise StudioError('parameter', 400, name='subjectBackground')
            if length > MAX_INPUT:
                raise StudioError('input_size',413)
            with tempfile.TemporaryDirectory(prefix='box-field-') as temp:
                folder=Path(temp)
                subject_track = None
                if subject_length:
                    subject_track = folder / 'subject-mask'
                    self.receive_subject_track(subject_track, subject_length)
                if 'demo' in params and uri.path == '/render':
                    source = DEMOS.get(params['demo'])
                    if source is None or length or not source.is_file():
                        raise StudioError('demo')
                else:
                    if not length:
                        raise StudioError('empty')
                    source=folder/'input'
                    self.receive(source, length)
                rendering = uri.path == '/render'
                media = None if rendering else probe(source)
                output = process(source, folder, params, rendering, self.connected, media, subject_track)
                headers = {}
                if media and not media.still:
                    headers = {'X-Studio-Source-Width': str(media.source_width),
                               'X-Studio-Source-Height': str(media.source_height)}
                self.deliver(output, downloadable=True, extra_headers=headers)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return
        except StudioError as exc:
            self.error(exc.status, exc.code, **exc.details)
        except (ValueError, OverflowError):
            self.error(400, 'metadata')
        except (OSError,subprocess.SubprocessError):
            self.error(500, 'filesystem')
        finally:
            BUSY.release()


def matching_studio(port):
    """Match the running helper and its assets without requesting a session token."""
    connection = HTTPConnection('127.0.0.1', port, timeout=2)
    try:
        # An older process may already be serving the updated files from disk.
        for path in ('/', '/grading.js', '/export-orb.js'):
            expected = ASSETS[path].read_bytes()
            connection.request('GET', path, headers={'Connection': 'close'})
            response = connection.getresponse()
            if (response.status != 200
                    or response.getheader('Server', '').partition(' ')[0] != Handler.server_version
                    or (path == '/' and response.headers.get_content_type() != 'text/html')
                    or response.getheader('X-Content-Type-Options') != 'nosniff'
                    or response.getheader('Cross-Origin-Resource-Policy') != 'same-origin'
                    or response.getheader('Content-Length') != str(len(expected))
                    or response.read(len(expected) + 1) != expected):
                return False
        return True
    except (OSError, HTTPException):
        return False
    finally:
        connection.close()


def show_studio(port, no_open):
    url = f'http://127.0.0.1:{port}/'
    print(url, flush=True)
    if not no_open:
        webbrowser.open(url)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--no-open',action='store_true',help='start without opening a browser')
    parser.add_argument('--port', type=int, default=57618, help='loopback port (default 57618, use 0 for a free port)')
    parser.add_argument('--reuse', action='store_true', help='open the existing Studio on this port if it matches this copy')
    args=parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error('The port must be between 0 and 65535.')
    os.umask(0o077)
    try:
        server = LocalServer(('127.0.0.1',args.port),Handler)
    except OSError as exc:
        if exc.errno != errno.EADDRINUSE or not args.port:
            raise
        if args.reuse and matching_studio(args.port):
            show_studio(args.port, args.no_open)
            return
        parser.exit(1, f'Port {args.port} is in use. If an older Studio is running, press Ctrl+C in its terminal '
                        'and relaunch to keep your saved tapes on this port. To start a separate session, '
                        'run python3 studio_server.py --port 0.\n')
    with server as srv:
        srv.address = f'127.0.0.1:{srv.server_port}'
        srv.origin='http://'+srv.address
        srv.token=secrets.token_urlsafe(32)
        show_studio(srv.server_port, args.no_open)
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            STOPPING.set()


if __name__ == '__main__':
    main()
