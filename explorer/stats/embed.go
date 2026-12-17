package main

import (
	"embed"
	"io/fs"
)

// all: includes underscore-prefixed subdirectories such as Nuxt's _nuxt/ assets.
//go:embed all:webui
var embeddedWebUIRoot embed.FS

func embeddedWebUI() fs.FS {
	sub, err := fs.Sub(embeddedWebUIRoot, "webui")
	if err != nil {
		panic(err)
	}
	return sub
}
