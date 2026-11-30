from array import array
import json
import math
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import studio_server as studio


class VideoExportTests(unittest.TestCase):
    def test_subject_export_rejects_missing_track_or_invalid_background(self):
        for background, track in [('keep', None), ('transparent', Path('track')), (None, Path('track'))]:
            params = {} if background is None else {'subjectBackground': background}
            with self.subTest(params=params), self.assertRaises(studio.StudioError) as err:
                studio.process(None, None, params, True, lambda: True, subject_track=track)
            self.assertEqual((err.exception.status, err.exception.details), (400, {'name': 'subjectBackground'}))

    def test_subject_mask_tracks_source_time_through_trim_and_obscured_frames(self):
        try:
            ffmpeg = studio.executable('ffmpeg')
            studio.executable('node')
            formats = studio.video_formats(ffmpeg)
        except studio.StudioError:
            self.skipTest('The local video tools are not installed')
        if not formats:
            self.skipTest('This installation has no supported video profiles')

        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            source, track = folder / 'moving-object.mkv', folder / 'mask.bin'
            width, height = 96, 48
            left, right = 18, 74
            positions = [left, left, left, None, right, right]
            frames = bytearray()
            masks = bytearray(struct.pack('<III', width, height, len(positions)))
            for frame, center in enumerate(positions):
                masks.extend(struct.pack('<d', frame / 10))
                mask = bytearray(width * height // 2)
                for y in range(height):
                    for x in range(width):
                        inside = center is not None and abs(x - center) <= 10 and abs(y - 24) <= 10
                        frames.extend((235, 137, 29) if inside else (47, 133, 87))
                        if inside:
                            i = y * width + x
                            mask[i // 2] |= 15 << ((i % 2) * 4)
                masks.extend(mask)
            track.write_bytes(masks)
            subprocess.run([ffmpeg, '-v', 'error', '-f', 'rawvideo', '-s', f'{width}x{height}', '-framerate', '10',
                            '-pix_fmt', 'rgb24', '-i', 'pipe:0', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6',
                            '-c:v', 'ffv1', '-c:a', 'pcm_s16le', str(source)], input=frames, check=True, timeout=10)

            for background, opacity in [('keep', '1'), ('hide', '1'), ('hide', '0')]:
                with self.subTest(background=background, opacity=opacity):
                    params = {'format': formats[0], 'variant': 'classic', 'palette': 'custom', 'colors': '3659F9',
                              'numberMode': 'off', 'start': '.22', 'end': '.5', 'opacity': opacity,
                              'subjectBackground': background}
                    out = studio.process(source, folder, params, True, lambda: True, subject_track=track)
                    decoded = subprocess.check_output([ffmpeg, '-v', 'error', '-i', str(out), '-an', '-fps_mode',
                                                       'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], timeout=10)
                    self.assertEqual(len(decoded), 3 * width * height * 3)
                    audio = subprocess.check_output([ffmpeg, '-v', 'error', '-i', str(out), '-map', '0:a:0',
                                                     '-f', 's16le', 'pipe:1'], timeout=10)
                    self.assertGreater(len(audio), 10_000)

                    def rgb(frame, x):
                        i = ((frame * height + 24) * width + x) * 3
                        return decoded[i:i+3]

                    for frame, current, other in [(0, left, right), (2, right, left)]:
                        r, g, b = rgb(frame, current)
                        self.assertGreater((b - r) if opacity == '1' else (r - b), 100)
                        for sample in (rgb(frame, other), rgb(1, current)):
                            if background == 'keep':
                                self.assertLess(max(abs(a - b) for a, b in zip(sample, (47, 133, 87))), 12)
                            else:
                                self.assertLess(max(sample), 12)

    def test_long_edge_and_even_rounding(self):
        cases = [
            (3840, 2160, 'source', (1920, 1080)),
            (3840, 2160, 'half', (960, 540)),
            (2048, 1138, 'source', (1920, 1066)),
            (2048, 1138, '1280', (1280, 712)),
            (900, 1600, '854', (480, 854)),
            (641, 359, '1920', (640, 358)),
            (641, 359, 'half', (320, 180)),
            (320, 180, '1280', (320, 180)),
        ]
        for width, height, size, expected in cases:
            with self.subTest(source=(width, height), size=size):
                self.assertEqual(studio.video_dimensions(width, height, size), expected)

    def test_square_pixels_after_rotation_and_single_frame_movie(self):
        metadata = {
            'streams': [{'index': 0, 'codec_type': 'video', 'width': 720, 'height': 576,
                         'sample_aspect_ratio': '16:15', 'avg_frame_rate': '24/1',
                         'side_data_list': [{'rotation': 90}], 'nb_frames': '1'}],
            'format': {'format_name': 'mov,mp4,m4a,3gp,3g2,mj2', 'duration': '0.04',
                       'tags': {'major_brand': 'isom'}},
        }
        reply = subprocess.CompletedProcess([], 0, json.dumps(metadata).encode())
        with tempfile.TemporaryDirectory() as folder, patch.object(studio, 'executable', return_value='ffprobe'), \
                patch.object(studio.subprocess, 'run', return_value=reply):
            source = Path(folder) / 'upload'
            source.touch()
            media = studio.probe(source, 'half')
        self.assertFalse(media.still)
        self.assertEqual((media.source_width, media.source_height), (576, 768))
        self.assertEqual((media.width, media.height), (288, 384))

    def test_invalid_export_options_are_rejected_before_decoding(self):
        with tempfile.TemporaryDirectory() as folder:
            for params, code in [({'format': 'gif'}, 'video_format'), ({'size': '4096'}, 'video_size'),
                                 ({'numberMode': 'sometimes'}, 'parameter'), ({'numberMode': ''}, 'parameter')]:
                with self.subTest(params=params), self.assertRaises(studio.StudioError) as err:
                    studio.process(Path(folder) / 'missing-input', Path(folder), params, True, lambda: True)
                self.assertEqual((err.exception.status, err.exception.code), (400, code))

    def test_grade_values_are_checked_before_decoding(self):
        self.assertIsNone(studio.parse_grade(None))
        valid = {'exposure': -.7, 'contrast': 100, 'saturation': 0, 'red': -75, 'green': 17, 'blue': -26}
        self.assertEqual(studio.parse_grade(json.dumps(valid)), valid)
        self.assertEqual(studio.parse_grade('{"red": 3}'), {'red': 3})
        for invalid in ('', '[]', 'null', 'nonsense', '{"red": null}', '{"red": true}', '{"red":"50"}',
                        '{"gamma": 1}', '{"contrast": -76}', '{"green": 101}', '{"exposure": 2.1}',
                        '{"saturation": -1}', '{"red": NaN}', '{"blue":1e999}', ' ' * 513):
            with self.subTest(grade=invalid), self.assertRaises(studio.StudioError) as err:
                studio.process(None, None, {'grade': invalid}, True, lambda: True)
            self.assertEqual((err.exception.status, err.exception.details), (400, {'name': 'grade'}))

    def test_shadow_cleanup_rejects_invalid_percentages_before_decoding(self):
        for value in ('', '-1', '101', '49.5', 'NaN', '1e2', '100%'):
            with self.subTest(value=value), self.assertRaises(studio.StudioError) as err:
                studio.process(None, None, {'shadowCleanup': value}, True, lambda: True)
            self.assertEqual((err.exception.status, err.exception.details), (400, {'name': 'shadowCleanup'}))

    def test_grade_is_applied_to_filter_samples_in_trimmed_video(self):
        try:
            ffmpeg = studio.executable('ffmpeg')
            studio.executable('node')
            available = studio.video_formats(ffmpeg)
        except studio.StudioError:
            self.skipTest('The local video tools are not installed')
        if not available:
            self.skipTest('This installation has no supported video profiles')

        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            source = folder / 'two-colours.mkv'
            pixel_count = 64 * 48
            frame_bytes = pixel_count * 3
            frames = bytes((198, 65, 23)) * (4 * pixel_count) + bytes((35, 202, 51)) * (4 * pixel_count)
            subprocess.run([ffmpeg, '-v', 'error', '-f', 'rawvideo', '-s', '64x48', '-framerate', '10',
                            '-pix_fmt', 'rgb24', '-i', 'pipe:0', '-c:v', 'ffv1', str(source)],
                           input=frames, check=True, timeout=10)

            def render(opacity='1', grade=None):
                params = {'format': available[0], 'variant': 'classic', 'palette': 'source',
                          'start': '.2', 'end': '.6', 'opacity': opacity}
                if grade is not None:
                    params['grade'] = json.dumps(grade)
                out = studio.process(source, folder, params, True, lambda: True)
                return subprocess.check_output([ffmpeg, '-v', 'error', '-i', str(out), '-an', '-fps_mode',
                                                'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'],
                                               timeout=10)

            def means(data, offset):
                frame = data[offset:offset + frame_bytes]
                return [sum(frame[c::3]) / pixel_count for c in range(3)]

            original = render()
            self.assertEqual(original, render(grade={'exposure': 0, 'contrast': 0, 'saturation': 100,
                                                     'red': 0, 'green': 0, 'blue': 0}))
            grey = render(grade={'saturation': 0})
            self.assertEqual(len(grey), 4 * frame_bytes)
            last = len(grey) - frame_bytes
            for offset in (0, last):
                rgb, mono = means(original, offset), means(grey, offset)
                self.assertGreater(max(rgb) - min(rgb), 60)
                self.assertLess(max(mono) - min(mono), 10)
            self.assertGreater(means(grey, last)[0], means(grey, 0)[0] + 20)
            self.assertEqual(render('0', {'red': 80, 'exposure': 1}), render('0'))

    def test_number_modes_in_a_trimmed_movie(self):
        try:
            ffmpeg = studio.executable('ffmpeg')
            studio.executable('node')
            formats = studio.video_formats(ffmpeg)
        except studio.StudioError:
            self.skipTest('The local video tools are not installed')
        if not formats:
            self.skipTest('This installation has no supported video profiles')

        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            source = folder / 'grey-ramp.mkv'
            width, height = 240, 96
            frame = b''.join(bytes([x]) * 3 for x in range(width)) * height
            subprocess.run([ffmpeg, '-v', 'error', '-f', 'rawvideo', '-s', f'{width}x{height}',
                            '-framerate', '10', '-pix_fmt', 'rgb24', '-i', 'pipe:0', '-c:v', 'ffv1',
                            str(source)], input=frame * 6, check=True, timeout=10)
            for variant in ('classic', 'merged'):
                with self.subTest(variant=variant):
                    params = {'variant': variant, 'format': formats[0], 'palette': 'custom',
                              'colors': '17152E,5ED0BF', 'grade': '{"contrast":-12}', 'pitch': '104',
                              'lumaKey': '.08', 'start': '.1', 'end': '.4'}
                    decoded = {}
                    for mode in (None, 'hybrid', 'always', 'off'):
                        if mode is not None:
                            params['numberMode'] = mode
                        out = studio.process(source, folder, params, True, lambda: True)
                        decoded[mode] = subprocess.check_output(
                            [ffmpeg, '-v', 'error', '-i', str(out), '-an', '-fps_mode', 'passthrough',
                             '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], timeout=10)
                        self.assertEqual(len(decoded[mode]), 3 * len(frame))
                    self.assertEqual(decoded[None], decoded['hybrid'])
                    self.assertEqual(len(set(decoded.values())), 3)

    def test_shadow_cleanup_in_exported_video(self):
        try:
            ffmpeg = studio.executable('ffmpeg')
            studio.executable('node')
            studio.executable('ffprobe')
            formats = studio.video_formats(ffmpeg)
        except studio.StudioError:
            self.skipTest('The local video tools are not installed')
        if not formats:
            self.skipTest('This installation has no supported video profiles')

        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            source = folder / 'shadows.mkv'
            width, height = 320, 64
            row = b''.join(bytes([grey]) * (80 * 3) for grey in (10, 22, 32, 180))
            frame = row * height
            subprocess.run([ffmpeg, '-v', 'error', '-f', 'rawvideo', '-s', f'{width}x{height}',
                            '-framerate', '10', '-pix_fmt', 'rgb24', '-i', 'pipe:0', '-c:v', 'ffv1',
                            str(source)], input=frame * 3, check=True, timeout=10)

            def shadow_intensity(data):
                # Sample the dark stripes, away from the bright stripe and codec boundaries.
                return sum(sum(data[(y * width) * 3:(y * width + 192) * 3]) for y in range(height))

            for variant in ('classic', 'merged'):
                with self.subTest(variant=variant):
                    params = {'variant': variant, 'format': formats[0], 'palette': 'custom', 'colors': 'FFFFAA',
                              'numberMode': 'off', 'pitch': '192', 'opacity': '1'}
                    decoded = {}
                    for value in (None, '0', '50', '75', '100'):
                        if value is not None:
                            params['shadowCleanup'] = value
                        out = studio.process(source, folder, params, True, lambda: True)
                        decoded[value] = subprocess.check_output(
                            [ffmpeg, '-v', 'error', '-i', str(out), '-frames:v', '1', '-pix_fmt', 'rgb24',
                             '-f', 'rawvideo', 'pipe:1'], timeout=10)
                    self.assertEqual(len(decoded[None]), len(frame))
                    self.assertEqual(decoded[None], decoded['50'])
                    for lower, upper in [('0', '50'), ('50', '75'), ('75', '100')]:
                        self.assertGreater(shadow_intensity(decoded[lower]), shadow_intensity(decoded[upper]))

    def test_available_profiles_encode_a_real_miniature_movie(self):
        try:
            ffmpeg, ffprobe = studio.executable('ffmpeg'), studio.executable('ffprobe')
        except studio.StudioError:
            self.skipTest('FFmpeg and ffprobe are not installed')
        available = studio.video_formats(ffmpeg)
        if not available:
            self.skipTest('This installation has no supported video profiles')
        codecs = {'mp4': ('h264', 'aac'), 'mov': ('h264', 'aac'), 'webm': ('vp9', 'opus')}
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            source = folder / ('source.' + available[0])
            pcm = folder / 'sample.pcm'
            pcm.write_bytes(bytes(14400 * 2))
            subprocess.run([ffmpeg, '-v', 'error', '-f', 'rawvideo', '-s', '64x36', '-framerate', '10',
                            '-pix_fmt', 'rgb24', '-i', 'pipe:0', '-f', 's16le', '-ar', '48000', '-ac', '1',
                            '-i', str(pcm), *studio.VIDEO_FORMATS[available[0]][1], str(source)],
                           input=bytes(3 * 64 * 36 * 3), check=True, timeout=10)
            for name in available:
                with self.subTest(format=name):
                    out = studio.process(source, folder, {'format': name, 'size': 'half', 'opacity': '0'},
                                         True, lambda: True)
                    metadata = subprocess.check_output([ffprobe, '-v', 'error', '-count_frames', '-show_entries',
                                                        'stream=codec_name,width,height,nb_read_frames',
                                                        '-of', 'json', str(out)], timeout=10)
                    video, audio = json.loads(metadata)['streams']
                    self.assertEqual((video['codec_name'], audio['codec_name']), codecs[name])
                    self.assertEqual((video['width'], video['height'], video['nb_read_frames']), (32, 18, '3'))
                    self.assertEqual(out.suffix, '.' + name)


    def test_selection_bounds(self):
        from fractions import Fraction
        video = studio.Media(64, 48, Fraction(10), False, 1.2, 0, 64, 48)
        for params, expected in [({'start': '.4'}, (400_000, 1_200_000)),
                                 ({'end': '.8'}, (0, 800_000)),
                                 ({'start': '1.19', 'end': '1.2'}, (1_190_000, 1_200_000))]:
            with self.subTest(params=params):
                self.assertEqual(studio.clip_range(params, video, video.duration), studio.ClipRange(*expected))
        for params in ({'start': 'NaN'}, {'end': 'inf'}, {'end': '-1'}, {'start': '-.01'},
                       {'end': '1.21'}, {'start': '1.2'}, {'start': '.8', 'end': '.4'},
                       {'start': '.4', 'end': '.4'}, {'end': ''}, {'start': 'x'}):
            with self.subTest(params=params), self.assertRaises(studio.StudioError) as err:
                studio.clip_range(params, video, video.duration)
            self.assertEqual((err.exception.status, err.exception.code), (400, 'video_trim'))
        still = studio.Media(64, 48, Fraction(1), True, 1., 0, 64, 48)
        with self.assertRaises(studio.StudioError):
            studio.clip_range({'end': '.5'}, still, still.duration)

    def test_half_open_trim_keeps_only_the_selected_scene_and_sound(self):
        try:
            ffmpeg, ffprobe, _ = (studio.executable(name) for name in ('ffmpeg', 'ffprobe', 'node'))
        except studio.StudioError:
            self.skipTest('The local video tools are not installed')
        available = studio.video_formats(ffmpeg)
        if not available:
            self.skipTest('This installation has no supported video profiles')

        def probe_output(out, metadata, *args):
            return json.loads(subprocess.check_output([ffprobe, '-v', 'error', *args, '-show_entries', metadata,
                                                       '-of', 'json', str(out)], timeout=10))

        def decode(out, *args):
            return subprocess.check_output([ffmpeg, '-v', 'error', '-i', str(out), *args, 'pipe:1'], timeout=10)

        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            source, pcm = folder / 'scenes.mkv', folder / 'tones.pcm'
            # Four red, four green, then four blue frames; each scene has its own
            # tone. FFV1 with a long GOP keeps the fixture independent of libx264.
            frame_bytes = 64 * 48 * 3
            frames = b''.join(bytes(c) * (64 * 48 * 4) for c in [(240, 20, 20), (18, 240, 20), (10, 20, 240)])
            sample_rate = 48000
            pcm.write_bytes(array('h', (round(12000 * math.sin(2 * math.pi * (200, 2000, 400)[i // 19200]
                                                              * i / sample_rate)) for i in range(57600))).tobytes())
            subprocess.run([ffmpeg, '-v', 'error', '-f', 'rawvideo', '-s', '64x48', '-framerate', '10',
                            '-pix_fmt', 'rgb24', '-i', 'pipe:0', '-f', 's16le', '-ar', '48000', '-ac', '1',
                            '-i', str(pcm), '-c:v', 'ffv1', '-g', '120', '-c:a', 'pcm_s16le', str(source)],
                           input=frames, check=True, timeout=10)
            for name in available:
                for opacity, variant in [('0', 'classic'), ('.5', 'classic'), ('1', 'merged')]:
                    with self.subTest(format=name, opacity=opacity):
                        params = {'format': name, 'variant': variant, 'palette': 'source', 'opacity': opacity,
                                  'start': '.4', 'end': '.8'}
                        out = studio.process(source, folder, params, True, lambda: True)
                        packets = probe_output(out, 'packet=pts_time,duration_time', '-select_streams', 'v')['packets']
                        self.assertEqual([float(p['pts_time']) for p in packets], [0., .1, .2, .3])
                        self.assertAlmostEqual(float(packets[-1]['duration_time']), .1, places=3)
                        pixels = decode(out, '-an', '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo')
                        self.assertEqual(len(pixels), 4 * frame_bytes)
                        for offset in range(0, len(pixels), frame_bytes):
                            frame = pixels[offset:offset + frame_bytes]
                            red, green, blue = (sum(frame[c::3]) for c in range(3))
                            self.assertGreater(green, 3 * max(red, blue))
                        samples = array('h')
                        # Opus signals priming/discard samples in the container;
                        # AAC also has a padded final packet outside its edit list.
                        limit = [] if name == 'webm' else ['-t', '0.400']
                        samples.frombytes(decode(out, '-vn', *limit,
                                                 '-ar', str(sample_rate), '-ac', '1', '-f', 's16le'))
                        self.assertEqual(len(samples), 19200)
                        for window in (samples[48:2448], samples[-2448:-48]):
                            crossings = sum((a > 0) != (b > 0) for a, b in zip(window, window[1:]))
                            self.assertAlmostEqual(crossings * sample_rate / (2 * len(window)), 2000, delta=40)

            # End-of-file with an implicit OUT and a range shorter than one input
            # frame. In particular, the last picture must be blue, not empty.
            silent = folder / 'silent.mkv'
            subprocess.run([ffmpeg, '-v', 'error', '-i', str(source), '-an', '-c:v', 'copy', '-live', '1',
                            str(silent)], check=True, timeout=10)
            self.assertEqual(studio.probe(silent).duration, 0)
            for name in available:
                with self.subTest(short_eof=name):
                    out = studio.process(silent, folder, {'format': name, 'opacity': '.5', 'palette': 'source',
                                                         'start': '1.19'}, True, lambda: True)
                    metadata = probe_output(out, 'format=duration:stream=codec_type')
                    self.assertEqual([s['codec_type'] for s in metadata['streams']], ['video'])
                    self.assertAlmostEqual(float(metadata['format']['duration']), .01, places=3)
                    pixels = decode(out, '-an', '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo')
                    self.assertEqual(len(pixels), frame_bytes)
                    self.assertGreater(sum(pixels[2::3]), 3 * max(sum(pixels[::3]), sum(pixels[1::3])))
                with self.subTest(subframe_scene_change=name):
                    out = studio.process(source, folder, {'format': name, 'opacity': '.5', 'palette': 'source',
                                                         'start': '.39', 'end': '.41'}, True, lambda: True)
                    packets = probe_output(out, 'packet=pts_time,duration_time', '-select_streams', 'v')['packets']
                    self.assertEqual([(float(p['pts_time']), float(p['duration_time'])) for p in packets],
                                     [(0., .01), (.01, .01)])
                    pixels = decode(out, '-an', '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo')
                    self.assertEqual(len(pixels), 2 * frame_bytes)
                    first, second = pixels[:frame_bytes], pixels[frame_bytes:]
                    self.assertGreater(sum(first[::3]), 3 * sum(first[1::3]))
                    self.assertGreater(sum(second[1::3]), 3 * sum(second[::3]))

            # The preview always covers the original clip, even for a client
            # that accidentally sends export-specific markers to /convert.
            if 'mp4' in available:
                original = studio.process(source, folder, {}, False, lambda: True).read_bytes()
                with_range = studio.process(source, folder, {'start': '.4', 'end': '.8'}, False, lambda: True)
                self.assertEqual(with_range.read_bytes(), original)


if __name__ == '__main__':
    unittest.main()
