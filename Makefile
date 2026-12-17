.PHONY: dev test gauntlet gauntlet-quick gauntlet-save hunt build preview typecheck clean

# Install dependencies only when package.json / package-lock.json change.
node_modules: package.json package-lock.json
	npm install
	@touch node_modules

dev: node_modules ## Start the dev server with hot reload
	npm run dev

test: node_modules ## Run unit tests
	npm test

gauntlet: node_modules ## Bond's regression suite: every opponent, compared to the saved baseline (~40s)
	npm run gauntlet

gauntlet-quick: node_modules ## Fast gauntlet while iterating (4 seeds x 30s, ~8s)
	npm run gauntlet -- --quick

gauntlet-save: node_modules ## Run the full gauntlet and save it as the new baseline
	npm run gauntlet -- --save

typecheck: node_modules
	npx tsc --noEmit

build: node_modules ## Production build into dist/
	npm run build

preview: build ## Serve the production build
	npm run preview

clean:
	rm -rf dist node_modules

hunt: node_modules ## Pit Hunter bots against Bond (how many does it take?)
	npm run hunt
