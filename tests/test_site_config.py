import hashlib
import importlib.util
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / ".github/scripts/site_config.py"
SPEC = importlib.util.spec_from_file_location("site_config", SCRIPT)
site = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(site)


class AssetStampTests(unittest.TestCase):
    def test_versions_track_contents_on_both_pages(self):
        with TemporaryDirectory() as folder:
            web = Path(folder)
            style = web / "styles.css"
            style.write_bytes(b"body{}")
            app = web / "app.js"
            app.write_bytes(b"old")
            index = web / "index.html"
            guide = web / "guide.html"
            shared = '<link href="./styles.css?v=old" rel="stylesheet">'
            vendor = '<script src="./vendor/fflate-0.8.2.js"></script>'
            remote = '<script src="https://example.org/app.js?v=keep"></script>'
            index.write_text(shared + "<script src='./app.js?v=manual'></script>" + vendor + remote, encoding="utf-8")
            guide.write_text(shared, encoding="utf-8")

            site.stamp_assets(web)
            css_hash = hashlib.sha256(style.read_bytes()).hexdigest()[:16]
            old_hash = hashlib.sha256(b"old").hexdigest()[:16]
            before = index.read_text(encoding="utf-8")
            self.assertIn(f"./styles.css?v={css_hash}", before)
            self.assertIn(f"./styles.css?v={css_hash}", guide.read_text(encoding="utf-8"))
            self.assertIn(f"./app.js?v={old_hash}", before)
            self.assertIn(vendor + remote, before)

            site.stamp_assets(web)
            self.assertEqual(index.read_text(encoding="utf-8"), before)
            app.write_bytes(b"new")
            site.stamp_assets(web)
            new_hash = hashlib.sha256(b"new").hexdigest()[:16]
            self.assertEqual(index.read_text(encoding="utf-8"), before.replace(old_hash, new_hash))

    def test_missing_referenced_asset_stops_deployment(self):
        with TemporaryDirectory() as folder:
            web = Path(folder)
            (web / "index.html").write_text('<script src="./missing.js?v=old"></script>', encoding="utf-8")
            with self.assertRaises(FileNotFoundError):
                site.stamp_assets(web)
