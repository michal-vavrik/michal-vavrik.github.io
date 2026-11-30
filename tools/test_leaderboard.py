"""Browser tests for the shared Supabase leaderboard on the game pages.

Run: python -m unittest discover -s tools -p "test_leaderboard.py" -v
Requires Playwright and Edge (or HOME_TEST_BROWSER pointing to a Chromium browser).
"""

import functools
import http.server
import json
import os
import threading
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlparse

try:
    from playwright.sync_api import expect, sync_playwright
except ImportError:
    sync_playwright = None

ROOT = Path(__file__).resolve().parent.parent
BROWSER = os.environ.get(
    "HOME_TEST_BROWSER", r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
)
TEST_CONFIG = (
    "window.LEADERBOARD_CONFIG = { url: 'https://example.supabase.co', key: 'sb_publishable_test' };"
)


@unittest.skipUnless(sync_playwright and Path(BROWSER).is_file(), "Playwright or browser unavailable")
class LeaderboardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        cls.server_thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.server_thread.start()
        cls.base = f"http://127.0.0.1:{cls.server.server_port}/"
        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch(executable_path=BROWSER)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()
        cls.server.shutdown()
        cls.server.server_close()
        cls.server_thread.join()

    def setUp(self):
        self.context = self.browser.new_context()
        self.context.route("https://**/*", lambda route: route.abort())
        self.context.add_init_script("sessionStorage.setItem('site-auth-role', 'full');")
        self.page = self.context.new_page()
        self.errors = []
        self.page.on("pageerror", lambda error: self.errors.append(str(error)))
        self.rows = []
        self.queries = []
        self.posts = []

    def tearDown(self):
        self.context.close()
        self.assertEqual(self.errors, [])

    def configure(self):
        self.context.route(
            "**/js/leaderboard-config.js*",
            lambda route: route.fulfill(content_type="application/javascript", body=TEST_CONFIG),
        )
        self.context.route("https://example.supabase.co/rest/v1/scores*", self.handle_scores)

    def handle_scores(self, route):
        request = route.request
        if request.method == "POST":
            body = json.loads(request.post_data)
            self.posts.append(body)
            row = dict(body, id=len(self.rows) + 100)
            self.rows.append(row)
            route.fulfill(status=201, content_type="application/json", body=json.dumps([row]))
            return
        query = parse_qs(urlparse(request.url).query)
        self.queries.append(query)
        game = query["game"][0].removeprefix("eq.")
        ascending = query["order"][0].startswith("score.asc")
        rows = [row for row in self.rows if row["game"] == game]
        rows.sort(key=lambda row: row["score"], reverse=not ascending)
        route.fulfill(content_type="application/json", body=json.dumps(rows[:10]))

    def open(self, page):
        self.page.goto(self.base + page)

    def offer(self, game, score, **options):
        """Recreates the board on the page's section and offers a result."""
        self.page.evaluate(
            """([game, score, options]) => {
                window.__board = window.Leaderboard.create(Object.assign({ game }, options));
                window.__board.offer(score, options);
            }""",
            [game, score, options],
        )

    def test_hidden_without_configuration(self):
        self.context.route(
            "**/js/leaderboard-config.js*",
            lambda route: route.fulfill(
                content_type="application/javascript",
                body="window.LEADERBOARD_CONFIG = { url: '', key: '' };",
            ),
        )
        self.open("snake.html")
        expect(self.page.locator("#leaderboard")).to_be_hidden()
        self.assertEqual(self.queries, [])

    def test_lists_scores_and_saves_new_result(self):
        self.rows = [
            {"id": 1, "game": "tetris", "name": "Alice", "score": 900, "seconds": None},
            {"id": 2, "game": "tetris", "name": "Bob", "score": 300, "seconds": None},
            {"id": 3, "game": "snake", "name": "Other", "score": 5000, "seconds": None},
        ]
        self.configure()
        self.open("tetris.html")
        board = self.page.locator("#leaderboard")
        expect(board.locator(".leaderboard__row")).to_have_count(2)
        expect(board.locator(".leaderboard__name").first).to_have_text("Alice")
        self.assertEqual(self.queries[0]["order"], ["score.desc,created_at.asc"])

        self.offer("tetris", 500)
        name = board.locator("#leaderboard-name")
        for invalid in ["x", "<script>", "a@b", "a!b"]:
            name.fill(invalid)
            name.press("Enter")
            expect(board.locator(".leaderboard__message.is-error")).to_be_visible()
        self.assertEqual(self.posts, [])

        name.fill("  Míša   V.  ")
        board.locator(".leaderboard__submit").click()
        expect(board.locator(".leaderboard__row.is-own .leaderboard__name")).to_have_text("Míša V.")
        expect(board.locator(".leaderboard__row.is-own .leaderboard__rank")).to_have_text("2.")
        expect(board.locator(".leaderboard__form")).to_be_hidden()
        expect(board.locator(".leaderboard__message")).to_have_text("Výsledek je uložený v síni slávy.")
        self.assertEqual(self.posts, [{"game": "tetris", "name": "Míša V.", "score": 500, "seconds": None}])
        self.assertEqual(self.page.evaluate("localStorage.getItem('leaderboard-name')"), "Míša V.")

    def test_typing_nickname_does_not_control_snake(self):
        self.configure()
        self.open("snake.html")
        overlay = self.page.locator("#snake-overlay")
        expect(overlay).to_be_visible()
        self.offer("snake", 12)
        name = self.page.locator("#leaderboard-name")
        name.fill("Hráč")
        name.press("Space")
        name.press("ArrowUp")
        expect(name).to_have_value("Hráč ")
        name.press("Enter")
        expect(self.page.locator(".leaderboard__row.is-own")).to_have_count(1)
        expect(overlay).to_be_visible()
        self.assertEqual(self.posts[0]["name"], "Hráč")

    def test_memory_uses_board_size_and_fewest_moves(self):
        self.rows = [{"id": 1, "game": "memory-6", "name": "Six", "score": 30, "seconds": 75}]
        self.configure()
        self.open("memory.html")
        board = self.page.locator("#leaderboard")
        self.page.select_option("#memory-difficulty", "6")
        expect(board.locator(".leaderboard__title")).to_contain_text("6 × 6")
        expect(board.locator(".leaderboard__score")).to_have_text("30 tahů · 01:15")
        last = self.queries[-1]
        self.assertEqual(last["game"], ["eq.memory-6"])
        self.assertEqual(last["order"], ["score.asc,seconds.asc.nullslast,created_at.asc"])


if __name__ == "__main__":
    unittest.main()
