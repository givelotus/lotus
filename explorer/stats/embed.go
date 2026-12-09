package main

import (
	"embed"
	"io/fs"
)

//go:embed webui
var embeddedWebUIRoot embed.FS

func embeddedWebUI() fs.FS {
	sub, err := fs.Sub(embeddedWebUIRoot, "webui")
	if err != nil {
		panic(err)
	}
	return sub
}
