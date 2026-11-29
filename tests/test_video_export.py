import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import studio_server as studio


class VideoExportTests(unittest.TestCase):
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
            for params, code in [({'format': 'gif'}, 'video_format'), ({'size': '4096'}, 'video_size')]:
                with self.subTest(params=params), self.assertRaises(studio.StudioError) as err:
                    studio.process(Path(folder) / 'missing-input', Path(folder), params, True, lambda: True)
                self.assertEqual((err.exception.status, err.exception.code), (400, code))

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


if __name__ == '__main__':
    unittest.main()
