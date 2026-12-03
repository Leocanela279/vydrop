// Package web holds the browser client: a Svelte + TypeScript app built by
// Vite into dist/, which is embedded into the server binary.
//
// Build it with `make web` (or `npm run build` in this directory) before
// building the Go server. dist/.gitkeep keeps the embed valid on a fresh
// clone; the server then explains that the frontend is not built.
package web

import "embed"

// Dist contains the Vite build output.
//
//go:embed all:dist
var Dist embed.FS
