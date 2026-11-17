import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import small_photos

UPLOAD = "members-photo/someone-1.webp"


class SmallPhotoTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.dir = Path(folder.name)
        self.source = self.dir / "source.webp"

    def make(self, frames, photo=UPLOAD, deployed=None):
        images = [Image.effect_noise((960, 540), 60 + i).convert("RGB") for i in range(frames)]
        images[0].save(self.source, "WEBP", save_all=True, append_images=images[1:], duration=50)
        with (
            mock.patch.object(small_photos, "deployed", return_value=deployed),
            mock.patch.object(small_photos, "local_copy", return_value=self.source),
        ):
            return small_photos.make(photo, self.dir)

    def test_moving_upload_becomes_small_video(self):
        import cv2

        self.assertEqual(self.make(8), "media/members/small/someone-1.mp4")
        video = cv2.VideoCapture(str(self.dir / "someone-1.mp4"))
        self.assertEqual((video.get(cv2.CAP_PROP_FRAME_WIDTH), video.get(cv2.CAP_PROP_FRAME_HEIGHT)), (480, 270))
        self.assertAlmostEqual(video.get(cv2.CAP_PROP_FPS), 20, delta=0.5)

    def test_still_photo_and_repository_video_are_left_alone(self):
        self.assertIsNone(self.make(1))
        self.assertIsNone(self.make(2, photo="media/members/someone.mp4"))

    def test_deployed_file_is_reused(self):
        with mock.patch.object(small_photos, "encode", side_effect=AssertionError):
            self.make(2, deployed=b"same")
        self.assertEqual((self.dir / "someone-1.mp4").read_bytes(), b"same")


if __name__ == "__main__":
    unittest.main()
