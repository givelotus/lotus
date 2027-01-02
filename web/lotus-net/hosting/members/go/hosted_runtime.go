package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	svix "github.com/svix/svix-webhooks/go"
)

type hostedCitizens struct {
	edge             *hostedEdge
	mail             *resendAccountMail
	queue            *accountMailQueue
	updatesMail      *resendAccountMail
	postalAddress    string
	resendWebhook    *svix.Webhook
	walletChains     *walletChains
	patreon          *patreonOAuthConfig
	testFundsEnabled bool
	sharedAuth       *sharedAuthConfig
}

func hostedCitizensFromEnvironment() (*hostedCitizens, error) {
	switch os.Getenv("LOTUS_CITIZENS_HOSTED_AUTH") {
	case "", "0":
		return nil, nil
	case "1":
	default:
		return nil, errors.New("LOTUS_CITIZENS_HOSTED_AUTH must be 0 or 1")
	}
	if os.Getenv("LOTUS_CITIZENS_PRIVATE_SIGNUP") != "" && os.Getenv("LOTUS_CITIZENS_PRIVATE_SIGNUP") != "0" {
		return nil, errors.New("Citizens can use only one account mode")
	}
	origin := os.Getenv("LOTUS_CITIZENS_ORIGIN")
	target := os.Getenv("LOTUS_CITIZENS_TARGET_ENV")
	gate := os.Getenv("LOTUS_CITIZENS_LOCAL_QUALIFICATION")
	if gate != "" && gate != "0" && gate != "1" {
		return nil, errors.New("invalid Citizens local qualification configuration")
	}
	local := gate == "1"
	if local && (target != "staging" || origin != "https://localhost:18444" || os.Getenv("LOTUS_CITIZENS_WALLET_ORIGIN") != "https://localhost:18443" || os.Getenv("LOTUS_CITIZENS_OPAQUE_SETUP") == "") {
		return nil, errors.New("Citizens local qualification requires exact staging HTTPS origins and shared authority")
	}
	edge, err := newHostedEdgeQualified(origin, os.Getenv("LOTUS_CITIZENS_UPSTREAM_HOST"), os.Getenv("LOTUS_CITIZENS_EDGE_SECRET"), local)
	if err != nil {
		return nil, err
	}
	if err := edge.configureDirectHosts(os.Getenv("LOTUS_CITIZENS_DIRECT_API_HOST")); err != nil {
		return nil, err
	}
	rawKey, err := tokenEncoding.DecodeString(os.Getenv("LOTUS_CITIZENS_MAIL_QUEUE_KEY"))
	if err != nil {
		return nil, errors.New("Citizens requires a 32-byte base64url mail queue key")
	}
	queue, err := newAccountMailQueue(rawKey)
	if err != nil {
		return nil, err
	}
	mail, err := accountMailFromEnvironment(origin)
	if err != nil {
		return nil, err
	}
	updatesMail, err := mail.from(os.Getenv("LOTUS_CITIZENS_UPDATES_SENDER"))
	if err != nil {
		return nil, err
	}
	var resendWebhook *svix.Webhook
	if secret := os.Getenv("LOTUS_CITIZENS_RESEND_WEBHOOK_SECRET"); secret != "" {
		resendWebhook, err = newResendNewsletterVerifier(secret)
		if err != nil {
			return nil, err
		}
	}
	chains, err := walletChainsFromEnvironment()
	if err != nil {
		return nil, err
	}
	testFunds := os.Getenv("LOTUS_CITIZENS_TEST_FUNDS")
	if testFunds != "" && testFunds != "0" && testFunds != "1" {
		return nil, errors.New("LOTUS_CITIZENS_TEST_FUNDS must be 0 or 1")
	}
	if testFunds == "1" && (chains == nil || chains.chains["testnet"] == nil) {
		return nil, errors.New("Citizens test funds require the testnet: set LOTUS_CITIZENS_TESTNET_CHRONIK_ORIGIN")
	}
	patreon, err := patreonOAuthFromEnvironment(origin)
	if err != nil {
		return nil, err
	}
	return &hostedCitizens{testFundsEnabled: testFunds == "1", walletChains: chains, patreon: patreon, edge: edge, queue: queue, mail: mail, updatesMail: updatesMail, postalAddress: strings.TrimSpace(os.Getenv("LOTUS_CITIZENS_POSTAL_ADDRESS")), resendWebhook: resendWebhook}, nil
}

func (c *hostedCitizens) register(mux *http.ServeMux, pool *pgxpool.Pool) *signup {
	service := &signup{pool: pool, edge: c.edge, origin: c.edge.browserOrigin, hashes: make(chan struct{}, 2), canLinkWallet: c.walletChains != nil, testFundsEnabled: c.testFundsEnabled, sharedAuthEnabled: c.sharedAuth != nil, authorityConfig: c.sharedAuth}
	service.registerSessions(mux)
	service.registerVaseAuth(mux)
	if c.sharedAuth != nil {
		service.registerSharedAuthority(mux, c.sharedAuth.vaseSecret)
		service.registerOpaque(mux, c.sharedAuth)
		service.registerAuthorityEmail(mux, c.sharedAuth, c.queue.Enqueue)
	}
	service.registerPatreon(mux, c.patreon)
	service.registerProfile(mux)
	service.registerAdmin(mux)
	service.registerUpdates(mux, updatesMailer{mail: c.updatesMail, postalAddress: c.postalAddress})
	handleNetwork := ""
	if c.walletChains != nil {
		handleNetwork = c.walletChains.fallback
	}
	service.registerHandleBinding(mux, handleNetwork)
	service.registerCardOrders(mux)
	service.registerGenesisGrind(mux)
	if c.walletChains != nil {
		service.registerWalletLink(mux, c.walletChains)
		// Test funds exist on the testnet only.
		if testnet := c.walletChains.chains["testnet"]; c.testFundsEnabled && testnet != nil {
			service.registerTestFunds(mux, &walletChains{fallback: "testnet", chains: map[string]*walletChain{"testnet": testnet}})
		}
		if len(c.walletChains.payouts) > 0 {
			service.registerMiningPayouts(mux, c.walletChains)
		}
	}
	service.registerHostedEnrollment(mux, c.queue.Enqueue)
	service.registerRecoveryRoutes(mux, nil, c.queue.Enqueue, hostedResetCooldown)
	if c.resendWebhook != nil {
		mux.HandleFunc(resendNewsletterWebhookPath, serveResendNewsletterWebhook(c.resendWebhook,
			func(ctx context.Context, message string, block resendNewsletterBlock) error {
				_, err := pool.Exec(ctx, `SELECT citizens.block_updates($1, $2, $3, $4)`,
					message, block.address, block.reason, block.happenedAt)
				return err
			}))
	}
	return service
}

func (c *hostedCitizens) deliver(ctx context.Context, pool *pgxpool.Pool) {
	var campaigns sync.WaitGroup
	campaigns.Go(func() { deliverCampaigns(ctx, pool, c.updatesMail, c.edge.apiOrigin()) })
	defer campaigns.Wait()
	for ctx.Err() == nil {
		work, err := c.queue.ProcessNext(ctx, pool, c.mail.Send)
		if ctx.Err() != nil {
			return
		}
		switch {
		case err != nil:
			log.Print("Citizens account mail worker operation failed")
		case work.Outcome == accountMailRejected || work.Outcome == accountMailExhausted:
			log.Printf("Citizens account mail outcome=%s", work.Outcome)
		}
		if work.ExpiredPruned != 0 || work.ExhaustedPruned != 0 {
			log.Printf("Citizens account mail expired=%d exhausted=%d", work.ExpiredPruned, work.ExhaustedPruned)
		}
		if err == nil && work.Outcome != accountMailIdle {
			continue
		}
		timer := time.NewTimer(time.Second)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}
