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
                "order": ["target", "influencer"]}
        base.update(extra)
        return base

    @staticmethod
    def input_args(inputs):
        """Split ffmpeg input options into one dict per input."""
        groups, current = [], {}
        for i, value in enumerate(inputs):
            if value == "-i":
                current["file"] = inputs[i + 1]; groups.append(current); current = {}
            elif value in ("-ss", "-t"):
                current[value] = float(inputs[i + 1])
        return groups

    def test_legacy_trim_and_offset(self):
        inputs, graph, label, size, duration = react.compose_plan(
            self.spec(offset=3, trim_start=5, trim_end=15), self.target, self.cam)
        groups = self.input_args(inputs)
        self.assertEqual(size, (1080, 1920))
        self.assertEqual(duration, 10)
        self.assertEqual(groups[0], {"-ss": 5.0, "-t": 10.0, "file": "t.mp4"})
        self.assertEqual(groups[1], {"-ss": 2.0, "-t": 10.0, "file": "i.mp4"})   # 2 s in at the cut, ends with the target
        self.assertIn("pad=", graph)
        self.assertEqual(label, "[a]")

    def test_split_clips_gaps_and_order(self):
        clips = {"target": [{"in": 0, "out": 4, "start": 0}, {"in": 10, "out": 14, "start": 4}],
                 "influencer": [{"in": 1, "out": 3, "start": 6}]}
        inputs, graph, _, _, duration = react.compose_plan(self.spec(clips=clips), self.target, self.cam)
        groups = self.input_args(inputs)
        self.assertEqual(duration, 8)
        self.assertEqual([g.get("-ss", 0) for g in groups], [0, 10.0, 1.0])
        self.assertIn("+4.000/TB", graph)                 # second target clip placed at 4 s
        self.assertIn("adelay=6000", graph)               # reaction audio at 6 s
        self.assertIn("[t0][t1]amix=inputs=2", graph)
        self.assertLess(graph.index("[bg][c0]"), graph.index("[c2]overlay"))

    def test_extended_clip_holds_last_frame(self):
        clips = {"target": [{"in": 18, "out": 25, "start": 0}], "influencer": []}
        inputs, graph, label, _, duration = react.compose_plan(self.spec(clips=clips), self.target, self.cam)
        self.assertEqual(self.input_args(inputs)[0]["-t"], 2.0)   # only 2 s of picture left in the file
        self.assertIn("tpad=stop_mode=clone:stop_duration=5.000", graph)
        self.assertEqual(duration, 7)

    def test_reversed_clip(self):
        clips = {"target": [{"in": 2, "out": 6, "start": 1, "rev": True}], "influencer": []}
        inputs, graph, _, _, duration = react.compose_plan(self.spec(clips=clips), self.target, self.cam)
        self.assertEqual(self.input_args(inputs)[0], {"-ss": 2.0, "-t": 4.0, "file": "t.mp4"})
        self.assertIn(",reverse,setpts=PTS-STARTPTS+1.000/TB", graph)
        self.assertIn("areverse,adelay=1000", graph)
        self.assertEqual(duration, 5)

    def test_reversed_clip_with_hold_and_negative_start(self):
        clips = {"target": [{"in": 18, "out": 23, "start": 0, "rev": True}], "influencer": []}
        _, graph, _, _, _ = react.compose_plan(self.spec(clips=clips), self.target, self.cam)
        self.assertIn("tpad=stop_mode=clone:stop_duration=3.000,reverse", graph)   # the held last frame comes first
        self.assertIn("areverse,adelay=3000", graph)
        self.assertEqual(react.normalize_clips([{"in": 2, "out": 8, "start": -1, "rev": True}], 20),
                         [{"in": 2, "out": 7, "start": 0.0, "rev": True}])

    def test_hidden_and_muted(self):
        spec = self.spec(clips={"target": [{"in": 0, "out": 5, "start": 0}], "influencer": [{"in": 0, "out": 5, "start": 0}]},
                         vol_target=0, vol_influencer=0)
        spec["layers"]["target"]["hidden"] = True
        _, graph, label, _, _ = react.compose_plan(spec, self.target, self.cam)
        self.assertNotIn("[0:v]", graph)
        self.assertIn("[bg][c1]overlay", graph)
        self.assertIsNone(label)

    def test_validate_compose(self):
        from downloader_ui.service import validate_compose
        with tempfile.TemporaryDirectory() as tmp:
            clip = Path(tmp) / "a.mp4"; clip.write_bytes(b"0")
            resolve = lambda v: str(clip) if v == "id1" else None
            data = {**self.spec(), "target": "id1", "influencer": "id1", "output": tmp,
                    "clips": {"target": [{"in": 0, "out": 5, "start": 0}], "influencer": []}}
            spec = validate_compose(data, resolve)
            self.assertEqual(spec["target"], str(clip))
            self.assertEqual(spec["clips"]["target"][0]["out"], 5)
            self.assertEqual(spec["layers"]["influencer"]["border"], 6)
            with self.assertRaisesRegex(ValueError, "influencer"):
                validate_compose({**data, "influencer": "missing"}, resolve)
            with self.assertRaises(ValueError):
                validate_compose({**data, "canvas": {"w": 99999, "h": 10}}, resolve)
            with self.assertRaisesRegex(ValueError, "empty"):
                validate_compose({**data, "clips": {"target": [], "influencer": []}}, resolve)
            with self.assertRaisesRegex(ValueError, "too short"):
                validate_compose({**data, "clips": {"target": [{"in": 1, "out": 1, "start": 0}]}}, resolve)
