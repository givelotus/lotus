package main

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net/http"
	"net/url"
	"os"
)

func accountMailFromEnvironment(origin string) (*resendAccountMail, error) {
	sender := os.Getenv("LOTUS_CITIZENS_RESEND_SENDER")
	providerKey := os.Getenv("LOTUS_CITIZENS_RESEND_API_KEY")
	relayURL := os.Getenv("LOTUS_CITIZENS_RESEND_RELAY_URL")
	relayToken := os.Getenv("LOTUS_CITIZENS_RESEND_RELAY_TOKEN")
	relayCA := os.Getenv("LOTUS_CITIZENS_RESEND_RELAY_CA")
	if relayURL == "" && relayToken == "" && relayCA == "" {
		return newResendAccountMail(providerKey, sender, origin)
	}
	if providerKey != "" {
		return nil, errors.New("Citizens mail relay requires the provider key to stay in the relay")
	}
	if relayCA == "" || relayToken == "" {
		return nil, errors.New("configure the Citizens mail relay URL, token and TLS certificate")
	}
	address, err := url.Parse(relayURL)
	if err != nil || address.Scheme != "https" || address.Hostname() == "" || address.User != nil ||
		relayURL != "https://"+address.Host+"/emails" {
		return nil, errors.New("configure a canonical HTTPS Citizens mail relay endpoint")
	}
	pem, err := os.ReadFile(relayCA)
	if err != nil {
		return nil, errors.New("read the Citizens mail relay TLS certificate")
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(pem) {
		return nil, errors.New("invalid Citizens mail relay TLS certificate")
	}
	mail, err := newResendAccountMail(relayToken, sender, origin)
	if err != nil {
		return nil, err
	}
	mail.endpoint = relayURL
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.TLSClientConfig = &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}
	mail.client.Transport = transport
	return mail, nil
}
