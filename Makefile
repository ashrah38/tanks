.PHONY: dev test bench build preview typecheck clean

# Install dependencies only when package.json / package-lock.json change.
node_modules: package.json package-lock.json
	npm install
	@touch node_modules

dev: node_modules ## Start the dev server with hot reload
	npm run dev

test: node_modules ## Run unit tests
	npm test

bench: node_modules ## Run Bond's headless stress test
	npm run bench:bond

typecheck: node_modules
	npx tsc --noEmit

build: node_modules ## Production build into dist/
	npm run build

preview: build ## Serve the production build
	npm run preview

clean:
	rm -rf dist node_modules
