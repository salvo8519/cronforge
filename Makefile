.PHONY: dev prod stop test lint format migrate db-reset

dev:
	npm run dev

prod:
	docker compose -f docker-compose.highscale.yml up -d --build

stop:
	docker compose -f docker-compose.highscale.yml down

test:
	npm test

lint:
	npm run lint

format:
	npm run format

migrate:
	npm run db:migrate

db-reset:
	npm run db:reset
