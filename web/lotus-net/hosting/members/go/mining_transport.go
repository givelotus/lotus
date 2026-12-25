package main

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
)

func miningTransport(origin *url.URL) (*http.Transport, error) {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	caFile := os.Getenv("LOTUS_CITIZENS_MINING_TLS_CA")
	certFile := os.Getenv("LOTUS_CITIZENS_MINING_TLS_CERT")
	keyFile := os.Getenv("LOTUS_CITIZENS_MINING_TLS_KEY")
	// The client certificate is for the HTTPS origin. A network read over
	// plain HTTP from a private relay has no TLS to present it to.
	if origin.Scheme != "https" || (caFile == "" && certFile == "" && keyFile == "") {
		return transport, nil
	}
	if !filepath.IsAbs(caFile) || !filepath.IsAbs(certFile) || !filepath.IsAbs(keyFile) {
		return nil, errors.New("Citizens mining mTLS requires absolute paths for the CA, certificate and key")
	}
	ca, err := os.ReadFile(caFile)
	if err != nil {
		return nil, errors.New("could not read the Citizens mining server CA")
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(ca) {
		return nil, errors.New("the Citizens mining server CA has no certificates")
	}
	certificate, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return nil, errors.New("could not load the Citizens mining client certificate and key")
	}
	transport.TLSClientConfig = &tls.Config{
		MinVersion:   tls.VersionTLS12,
		RootCAs:      roots,
		Certificates: []tls.Certificate{certificate},
	}
	return transport, nil
}
