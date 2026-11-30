-- Sdílený žebříček her. Spusťte jednou v Supabase: SQL Editor → New query → Run.

create table if not exists public.scores (
	id bigint generated always as identity primary key,
	game text not null check (game in (
		'snake', 'tetris', '2048',
		'memory-4', 'memory-6', 'memory-8', 'memory-10', 'memory-12'
	)),
	name text not null check (
		char_length(name) between 2 and 16
		and name = btrim(name)
		and name !~ '[[:cntrl:]]'
		and name !~ '\s\s'
	),
	score integer not null check (score >= 0),
	seconds integer check (seconds >= 0),
	created_at timestamptz not null default now()
);

create index if not exists scores_game_score_idx on public.scores (game, score);

alter table public.scores enable row level security;

drop policy if exists "Scores are readable by everyone" on public.scores;
create policy "Scores are readable by everyone"
	on public.scores for select
	to anon, authenticated
	using (true);

drop policy if exists "Everyone can add a score" on public.scores;
create policy "Everyone can add a score"
	on public.scores for insert
	to anon, authenticated
	with check (true);

-- Úpravy a mazání jsou možné jen z administrace Supabase.
revoke update, delete, truncate on public.scores from anon, authenticated;
grant select, insert on public.scores to anon, authenticated;
