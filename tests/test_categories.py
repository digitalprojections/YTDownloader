import json
import tempfile
import unittest
from pathlib import Path

from downloader_ui.service import DownloadService, clean_category


class CategoryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        jobs = [{"id": "a", "state": "completed", "request": {"mode": "video"}, "files": [], "logs": [], "title": "A"},
                {"id": "b", "state": "completed", "request": {"mode": "audio"}, "files": [], "logs": [], "title": "B"}]
        (self.dir / "history.json").write_text(json.dumps(jobs), encoding="utf-8")
        self.service = DownloadService(self.dir)

    def tearDown(self):
        self.tmp.cleanup()

    def test_assign_creates_and_persists(self):
        self.service.set_category("a", "  My   Shorts ")
        self.service.set_category("b", "my shorts")          # same category, different case
        self.assertEqual(self.service.categories, ["My Shorts"])
        self.assertEqual([j["category"] for j in self.service.jobs], ["My Shorts", "My Shorts"])
        reloaded = DownloadService(self.dir)
        self.assertEqual(reloaded.categories, ["My Shorts"])
        self.assertEqual(reloaded.jobs[0]["category"], "My Shorts")

    def test_rename_and_delete_update_items(self):
        self.service.set_category("a", "Music")
        self.service.edit_category("rename", "Music", "Songs")
        self.assertEqual(self.service.jobs[0]["category"], "Songs")
        self.service.edit_category("delete", "Songs")
        self.assertEqual(self.service.categories, [])
        self.assertEqual(self.service.jobs[0]["category"], "")

    def test_validation(self):
        self.assertEqual(len(clean_category("x" * 100)), 40)
        with self.assertRaises(ValueError):
            self.service.set_category("missing", "Music")
        with self.assertRaises(ValueError):
            self.service.edit_category("add", "   ")
        with self.assertRaises(ValueError):
            self.service.edit_category("explode", "Music")
