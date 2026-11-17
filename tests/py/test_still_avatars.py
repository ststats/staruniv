import hashlib
import io
import sys
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import still_avatars


def gif() -> bytes:
    out = io.BytesIO()
    frames = [Image.effect_noise((400, 300), 90 + i).convert("P") for i in range(6)]
    frames[0].save(out, "GIF", save_all=True, append_images=frames[1:])
    return out.getvalue()


class StillAvatarTest(unittest.TestCase):
    def run_make(self, body, deployed=None):
        def download(url, headers=None):
            response = mock.MagicMock()
            response.__enter__.return_value = response
            response.read.return_value = b"deployed" if url.startswith(still_avatars.SITE) else body
            response.headers = {"Content-Length": str(len(body)), "Last-Modified": "day"}
            return response

        with (
            mock.patch.object(still_avatars, "download", download),
            mock.patch.object(still_avatars, "face_score", return_value=0),
        ):
            made = still_avatars.make("someone", deployed or {})
        return made and made[2]

    def test_moving_photo_becomes_one_small_square(self):
        body = gif()
        self.assertGreater(len(body), still_avatars.HEAVY)
        with Image.open(io.BytesIO(self.run_make(body))) as image:
            self.assertEqual(image.size, (still_avatars.SIZE, still_avatars.SIZE))
            self.assertEqual(getattr(image, "n_frames", 1), 1)

    def test_light_photo_is_left_alone(self):
        self.assertIsNone(self.run_make(b"RIFF" + b"0" * 1000))

    def test_unchanged_photo_is_reused(self):
        body = gif()
        version = hashlib.sha256(f"{len(body)} None day".encode()).hexdigest()[:8]
        self.assertEqual(self.run_make(body, {"someone": version}), b"deployed")

    def test_broken_photo_is_skipped(self):
        self.assertIsNone(self.run_make(b"GIF8" + b"0" * still_avatars.HEAVY))


if __name__ == "__main__":
    unittest.main()
