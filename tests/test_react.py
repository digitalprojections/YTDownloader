import tempfile
import unittest
from pathlib import Path

from downloader_ui import react
from downloader_ui.service import validate_request, react_command, build_command, settings_only


class ReactRequestTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.clip = Path(self.tmp.name) / "clip.mp4"
        self.clip.write_bytes(b"0")

    def tearDown(self):
        self.tmp.cleanup()

    def test_accepts_link_and_local_file(self):
        r = validate_request({"mode": "react", "url": "https://youtu.be/abcdefghijk", "react_url": f'"{self.clip}"',
                              "offset": "2.5", "layout": "stack", "audio": "mix", "size": 40, "output": self.tmp.name})
        self.assertEqual(r["react_url"], str(self.clip.resolve()))
        self.assertEqual(r["offset"], 2.5)
        self.assertFalse(r["playlist"])

    def test_needs_both_clips(self):
        with self.assertRaisesRegex(ValueError, "reaction clip"):
            validate_request({"mode": "react", "url": str(self.clip), "output": self.tmp.name})
        with self.assertRaisesRegex(ValueError, "main"):
            validate_request({"mode": "react", "url": "C:/nope/missing.mp4", "react_url": str(self.clip), "output": self.tmp.name})

    def test_rejects_bad_options(self):
        base = {"mode": "react", "url": str(self.clip), "react_url": str(self.clip), "output": self.tmp.name}
        for bad in ({"layout": "grid"}, {"audio": "loud"}, {"size": 90}, {"offset": "soon"}):
            with self.assertRaises(ValueError):
                validate_request({**base, **bad})

    def test_commands(self):
        r = validate_request({"mode": "react", "url": "https://youtu.be/abcdefghijk", "react_url": str(self.clip), "output": self.tmp.name})
        self.assertIn("bv*[height<=1080]+ba/b[height<=1080]/b", build_command(r, self.tmp.name))
        cmd = react_command(r, "a.mkv", "b.mp4")
        self.assertEqual(cmd[cmd.index("--layout") + 1], "pip")
        self.assertEqual(cmd[cmd.index("--audio") + 1], "duck")

    def test_settings_remember_react_mode(self):
        self.assertEqual(settings_only({"mode": "react", "output": self.tmp.name, "layout": "side"})["mode"], "react")


class ReactFilterTests(unittest.TestCase):
    main = {"w": 1920, "h": 1080, "fps": 30.0, "duration": 10, "audio": True}
    cam = {"w": 1280, "h": 720, "fps": 30.0, "duration": 12, "audio": True}

    def test_layout_canvas_sizes(self):
        self.assertEqual(react.build_filter(self.main, self.cam, "pip", "br", 30, 0, "duck")[1], (1920, 1080))
        self.assertEqual(react.build_filter(self.main, self.cam, "side", "br", 30, 0, "duck")[1], (1920, 1080))
        self.assertEqual(react.build_filter(self.main, self.cam, "stack", "br", 30, 0, "duck")[1], (1080, 1920))

    def test_ducking_and_offset(self):
        graph, _, label = react.build_filter(self.main, self.cam, "pip", "br", 30, 2.5, "duck")
        self.assertIn("sidechaincompress", graph)
        self.assertIn("adelay=2500", graph)
        self.assertIn("+2.500/TB", graph)
        self.assertEqual(label, "[a]")

    def test_missing_audio_falls_back(self):
        silent = {**self.cam, "audio": False}
        graph, _, label = react.build_filter(self.main, silent, "pip", "br", 30, 0, "duck")
        self.assertNotIn("[1:a]", graph)
        _, _, none = react.build_filter({**self.main, "audio": False}, silent, "pip", "br", 30, 0, "duck")
        self.assertIsNone(none)


if __name__ == "__main__":
    unittest.main()


class ComposeTests(unittest.TestCase):
    target = {"w": 1920, "h": 1080, "fps": 30.0, "duration": 20, "audio": True}
    cam = {"w": 1080, "h": 1920, "fps": 30.0, "duration": 15, "audio": True}

    def spec(self, **extra):
        base = {"canvas": {"w": 1080, "h": 1920}, "target": "t.mp4", "influencer": "i.mp4", "output": ".",
                "layers": {"target": {"x": 0, "y": 0, "w": 1080, "h": 960, "fit": "contain"},
                           "influencer": {"x": 0, "y": 960, "w": 1080, "h": 960, "fit": "cover", "py": 0.2, "border": 6}},
                "order": ["target", "influencer"], "offset": 3, "trim_start": 5, "trim_end": 15}
        base.update(extra)
        return base

    def test_trim_and_offset_math(self):
        inputs, graph, label, size, duration = react.compose_plan(self.spec(), self.target, self.cam)
        self.assertEqual(size, (1080, 1920))
        self.assertEqual(duration, 10)
        self.assertEqual(inputs[:4], ["-ss", "5.000", "-t", "10.000"])
        self.assertIn("-ss", inputs[5:])           # influencer already running at the cut: skip 2 s of it
        self.assertEqual(inputs[inputs.index("-ss", 5) + 1], "2.000")
        self.assertEqual(inputs[inputs.index("-t", 5) + 1], "13.000")   # 15 s clip minus the 2 s skipped
        self.assertIn("pad=", graph)
        self.assertEqual(label, "[a]")

    def test_influencer_appears_later(self):
        inputs, graph, _, _, _ = react.compose_plan(self.spec(offset=8), self.target, self.cam)
        self.assertEqual(inputs.count("-ss"), 1)
        self.assertIn("+3.000/TB", graph)
        self.assertIn("adelay=3000", graph)

    def test_order_and_muting(self):
        _, graph, label, _, _ = react.compose_plan(self.spec(order=["influencer", "target"], vol_target=0, vol_influencer=0),
                                                   self.target, self.cam)
        self.assertLess(graph.index("[bg][iv]"), graph.index("[l0][tv]"))
        self.assertIsNone(label)

    def test_influencer_trim_and_hidden_track(self):
        spec = self.spec(offset=8, inf_in=4, inf_out=10)
        spec["layers"]["target"]["hidden"] = True
        inputs, graph, _, _, _ = react.compose_plan(spec, self.target, self.cam)
        self.assertEqual(inputs[inputs.index("-ss", 5) + 1], "4.000")   # starts from the reaction's in point
        self.assertEqual(inputs[inputs.index("-t", 5) + 1], "6.000")    # in 4 s .. out 10 s
        self.assertNotIn("[tv]", graph)
        self.assertIn("[bg][iv]overlay", graph)
        both_hidden = self.spec(); both_hidden["layers"]["target"]["hidden"] = both_hidden["layers"]["influencer"]["hidden"] = True
        self.assertIn("[bg]format=yuv420p[v]", react.compose_plan(both_hidden, self.target, self.cam)[1])

    def test_validate_compose(self):
        from downloader_ui.service import validate_compose
        with tempfile.TemporaryDirectory() as tmp:
            clip = Path(tmp) / "a.mp4"; clip.write_bytes(b"0")
            resolve = lambda v: str(clip) if v == "id1" else None
            data = {**self.spec(), "target": "id1", "influencer": "id1", "output": tmp}
            spec = validate_compose(data, resolve)
            self.assertEqual(spec["target"], str(clip))
            self.assertEqual(spec["layers"]["influencer"]["border"], 6)
            with self.assertRaisesRegex(ValueError, "influencer"):
                validate_compose({**data, "influencer": "missing"}, resolve)
            with self.assertRaises(ValueError):
                validate_compose({**data, "canvas": {"w": 99999, "h": 10}}, resolve)
