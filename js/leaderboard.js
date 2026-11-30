/**
 * Sdílený žebříček her uložený v Supabase.
 *
 * Hra si vytvoří žebříček přes Leaderboard.create() a po dohrání zavolá
 * offer(score). Hráč pak může výsledek uložit pod přezdívkou. Bez vyplněné
 * konfigurace v leaderboard-config.js zůstane žebříček skrytý a hry fungují
 * jako dřív.
 */
(function () {
	'use strict';

	var LIMIT = 10;
	var TIMEOUT = 8000;
	var NAME_KEY = 'leaderboard-name';
	var NAME_MIN = 2;
	var NAME_MAX = 16;
	var NAME_PATTERN = /^[\p{L}\p{N}_.-](?:[\p{L}\p{N} _.-]*[\p{L}\p{N}_.-])?$/u;

	var config = window.LEADERBOARD_CONFIG || {};
	var configured = Boolean(config.url && config.key);

	function t(key, vars) {
		return window.I18n ? window.I18n.t(key, vars) : key;
	}

	function normalizeName(value) {
		return String(value || '').trim().replace(/\s+/g, ' ');
	}

	function isValidName(name) {
		return name.length >= NAME_MIN && name.length <= NAME_MAX && NAME_PATTERN.test(name);
	}

	function readName() {
		try {
			return window.localStorage.getItem(NAME_KEY) || '';
		} catch (err) {
			return '';
		}
	}

	function writeName(name) {
		try {
			window.localStorage.setItem(NAME_KEY, name);
		} catch (err) {
			/* Zapamatování přezdívky je nepovinné. */
		}
	}

	function formatTime(seconds) {
		var minutes = Math.floor(seconds / 60);
		return String(minutes).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
	}

	function request(path, options) {
		var controller = new AbortController();
		var timer = window.setTimeout(function () {
			controller.abort();
		}, TIMEOUT);
		var headers = { apikey: config.key, Accept: 'application/json' };
		// Starší anon klíče jsou JWT a Supabase je čeká i v hlavičce Authorization.
		if (/^eyJ/.test(config.key)) {
			headers.Authorization = 'Bearer ' + config.key;
		}
		if (options && options.body) {
			headers['Content-Type'] = 'application/json';
			headers.Prefer = 'return=representation';
		}

		// Project URL může být zkopírovaná i s koncovkou /rest/v1/.
		var base = config.url.replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
		return fetch(base + '/rest/v1/' + path, {
			method: options && options.method || 'GET',
			headers: headers,
			body: options && options.body ? JSON.stringify(options.body) : undefined,
			signal: controller.signal
		}).then(function (response) {
			if (!response.ok) {
				throw new Error('HTTP ' + response.status);
			}
			return response.json();
		}).finally(function () {
			window.clearTimeout(timer);
		});
	}

	function element(tag, className, text) {
		var el = document.createElement(tag);
		if (className) {
			el.className = className;
		}
		if (text !== undefined) {
			el.textContent = text;
		}
		return el;
	}

	/**
	 * options.game       – klíč hry v tabulce (např. 'snake', 'memory-6')
	 * options.ascending  – true, pokud vyhrává nižší skóre (Pexeso: tahy)
	 * options.subtitleKey – volitelný podtitul, např. velikost plochy
	 */
	function create(options) {
		var root = options.element || document.getElementById('leaderboard');
		var noop = { offer: function () {}, setGame: function () {} };
		if (!root || !configured) {
			return noop;
		}

		var game = options.game;
		var ascending = Boolean(options.ascending);
		var subtitleKey = options.subtitleKey || '';
		var rows = [];
		var status = 'loading';
		var pending = null;
		var savedId = null;
		var saving = false;
		var messageKey = '';
		var loadToken = 0;

		root.replaceChildren();
		var heading = element('h2', 'leaderboard__title');
		heading.id = 'leaderboard-title';
		root.setAttribute('aria-labelledby', heading.id);

		var form = element('form', 'leaderboard__form');
		form.noValidate = true;
		form.hidden = true;
		var result = element('p', 'leaderboard__result');
		var field = element('div', 'leaderboard__field');
		var label = element('label', 'leaderboard__label');
		label.htmlFor = 'leaderboard-name';
		var input = element('input', 'leaderboard__input');
		input.id = 'leaderboard-name';
		input.name = 'nickname';
		input.type = 'text';
		input.maxLength = NAME_MAX;
		input.autocomplete = 'nickname';
		input.spellcheck = false;
		input.value = readName();
		var submit = element('button', 'game__button leaderboard__submit');
		submit.type = 'submit';
		var message = element('p', 'leaderboard__message');
		message.setAttribute('role', 'status');
		message.setAttribute('aria-live', 'polite');
		field.append(input, submit);
		form.append(result, label, field);

		var list = element('ol', 'leaderboard__list');
		var statusEl = element('p', 'leaderboard__status');
		root.append(heading, form, message, list, statusEl);
		root.hidden = false;

		function scoreText(row) {
			if (ascending) {
				return t('leaderboard.memoryResult', {
					moves: row.score,
					time: formatTime(row.seconds || 0)
				});
			}
			return String(row.score);
		}

		function render() {
			heading.textContent = subtitleKey
				? t('leaderboard.title') + ' · ' + t(subtitleKey)
				: t('leaderboard.title');
			label.textContent = t('leaderboard.name');
			input.placeholder = t('leaderboard.namePlaceholder');
			submit.textContent = t(saving ? 'leaderboard.saving' : 'leaderboard.save');
			submit.disabled = saving;
			input.disabled = saving;

			form.hidden = !pending;
			if (pending) {
				result.textContent = t('leaderboard.result', { score: scoreText(pending) });
			}
			message.textContent = messageKey ? t(messageKey) : '';
			message.hidden = !messageKey;
			message.classList.toggle('is-error', messageKey !== 'leaderboard.saved');

			list.replaceChildren();
			rows.forEach(function (row, index) {
				var item = element('li', 'leaderboard__row');
				item.classList.toggle('is-own', row.id === savedId);
				item.append(
					element('span', 'leaderboard__rank', String(index + 1) + '.'),
					element('span', 'leaderboard__name', row.name),
					element('span', 'leaderboard__score', scoreText(row))
				);
				list.appendChild(item);
			});
			list.hidden = rows.length === 0;

			var statusKey = {
				loading: 'leaderboard.loading',
				error: 'leaderboard.loadError',
				empty: 'leaderboard.empty'
			}[status];
			statusEl.textContent = statusKey ? t(statusKey) : '';
			statusEl.hidden = !statusKey;
		}

		function load() {
			var token = ++loadToken;
			var order = ascending
				? 'score.asc,seconds.asc.nullslast,created_at.asc'
				: 'score.desc,created_at.asc';
			status = rows.length ? 'ready' : 'loading';
			render();
			return request('scores?select=id,name,score,seconds&game=eq.' + encodeURIComponent(game)
				+ '&order=' + order + '&limit=' + LIMIT).then(function (data) {
				if (token !== loadToken) {
					return;
				}
				rows = Array.isArray(data) ? data : [];
				status = rows.length ? 'ready' : 'empty';
				render();
			}, function () {
				if (token !== loadToken) {
					return;
				}
				rows = [];
				status = 'error';
				render();
			});
		}

		form.addEventListener('submit', function (event) {
			event.preventDefault();
			if (!pending || saving) {
				return;
			}
			var name = normalizeName(input.value);
			input.value = name;
			if (!isValidName(name)) {
				messageKey = 'leaderboard.nameInvalid';
				render();
				input.focus();
				return;
			}

			writeName(name);
			saving = true;
			messageKey = '';
			render();
			var entry = { game: game, name: name, score: pending.score, seconds: pending.seconds };
			var savedGame = game;
			request('scores', { method: 'POST', body: entry }).then(function (data) {
				saving = false;
				if (savedGame !== game) {
					render();
					return;
				}
				savedId = Array.isArray(data) && data[0] ? data[0].id : null;
				pending = null;
				messageKey = 'leaderboard.saved';
				return load();
			}, function () {
				saving = false;
				messageKey = 'leaderboard.saveError';
				render();
			});
		});

		document.addEventListener('site:langchange', render);
		load();

		return {
			offer: function (score, extra) {
				if (!ascending && score <= 0) {
					return;
				}
				pending = { score: score, seconds: extra && extra.seconds !== undefined ? extra.seconds : null };
				messageKey = '';
				render();
			},
			setGame: function (nextGame, nextSubtitleKey) {
				subtitleKey = nextSubtitleKey || '';
				if (nextGame === game) {
					render();
					return;
				}
				game = nextGame;
				pending = null;
				savedId = null;
				messageKey = '';
				rows = [];
				load();
			}
		};
	}

	window.Leaderboard = { create: create, isValidName: isValidName, normalizeName: normalizeName };
})();
