.PHONY: build web run dev test check clean

# Build the frontend, then the single server binary.
build: web
	go build -o bin/vydrop ./cmd/server

web: web/node_modules
	cd web && npm run build

web/node_modules: web/package.json web/package-lock.json
	cd web && npm ci
	@touch $@

run: build
	./bin/vydrop

# Hot-reload frontend on :5173, proxying /ws and /api to the Go server on :8000.
# Run `go run ./cmd/server` in another terminal.
dev: web/node_modules
	cd web && npm run dev

test: web
	cd web && npm test
	go test -race ./...

check: web/node_modules
	go vet ./...
	cd web && npm run check

clean:
	rm -rf bin web/dist/assets web/dist/index.html
