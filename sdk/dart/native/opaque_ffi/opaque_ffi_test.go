package main

import (
	"bytes"
	"testing"

	"github.com/bytemare/opaque"
)

// Helper that constructs an OPAQUE server identically to
// web/lotus-net/hosting/members/go/opaque_authority.go (generateOpaqueSetup / sharedAuthFromEnvironment).
func newAuthorityServer(t *testing.T) (*opaque.Server, *opaque.Deserializer, []byte) {
	t.Helper()
	cfg := opaque.DefaultConfiguration()
	priv, pub := cfg.KeyGen()
	pubBytes := pub.Encode()
	material := &opaque.ServerKeyMaterial{
		PrivateKey:     priv,
		PublicKeyBytes: pubBytes,
		OPRFGlobalSeed: cfg.GenerateOPRFSeed(),
		Identity:       pubBytes,
	}
	srv, err := cfg.Server()
	if err != nil {
		t.Fatalf("cfg.Server(): %v", err)
	}
	if err := srv.SetKeyMaterial(material); err != nil {
		t.Fatalf("SetKeyMaterial: %v", err)
	}
	deser, err := cfg.Deserializer()
	if err != nil {
		t.Fatalf("cfg.Deserializer(): %v", err)
	}
	return srv, deser, pubBytes
}

func TestAuthorityConfigurationInvariants(t *testing.T) {
	cfg := opaque.DefaultConfiguration()
	if cfg.OPRF != opaque.RistrettoSha512 {
		t.Fatalf("unexpected OPRF group: %v", cfg.OPRF)
	}
	if cfg.AKE != opaque.RistrettoSha512 {
		t.Fatalf("unexpected AKE group: %v", cfg.AKE)
	}
	if len(cfg.Context) != 0 {
		t.Fatalf("expected empty context, got %x", cfg.Context)
	}
	params := cfg.KSF.DefaultParameters()
	if len(params) != 3 || params[0] != 3 || params[1] != 65536 || params[2] != 4 {
		t.Fatalf("expected Argon2id (t=3, m=65536, p=4) matching @serenity-kit/opaque memory-constrained, got %v", params)
	}
}

func TestOpaqueRegistrationAndLoginInteropWithAuthority(t *testing.T) {
	srv, deser, serverPubKey := newAuthorityServer(t)
	credentialID := []byte("10000000-0000-4000-8000-000000000002")
	password := []byte("a-high-entropy-synthetic-password")

	// 1. Registration through the FFI session layer.
	regHandle := newClientHandle()
	if regHandle == 0 {
		t.Fatal("newClientHandle returned 0")
	}
	defer freeClientHandle(0) // no-op safety check

	regSession := getSession(regHandle)
	regReq, err := regSession.client.RegistrationInit(password)
	if err != nil {
		t.Fatalf("RegistrationInit: %v", err)
	}
	regReqBytes := regReq.Serialize()
	if len(regReqBytes) != 32 {
		t.Fatalf("expected 32-byte RegistrationRequest (authority max 32), got %d", len(regReqBytes))
	}

	parsedReq, err := deser.RegistrationRequest(regReqBytes)
	if err != nil {
		t.Fatalf("server deserialize RegistrationRequest: %v", err)
	}
	regResp, err := srv.RegistrationResponse(parsedReq, credentialID, nil)
	if err != nil {
		t.Fatalf("server RegistrationResponse: %v", err)
	}
	regRespBytes := regResp.Serialize()
	if len(regRespBytes) != 64 {
		t.Fatalf("expected 64-byte RegistrationResponse, got %d", len(regRespBytes))
	}

	parsedResp, err := regSession.deser.RegistrationResponse(regRespBytes)
	if err != nil {
		t.Fatalf("client deserialize RegistrationResponse: %v", err)
	}
	if !bytes.Equal(parsedResp.ServerPublicKey, serverPubKey) {
		t.Fatalf("server public key mismatch")
	}
	record, regExportKey, err := regSession.client.RegistrationFinalize(parsedResp, nil, nil)
	if err != nil {
		t.Fatalf("RegistrationFinalize: %v", err)
	}
	recordBytes := record.Serialize()
	if len(recordBytes) != 192 {
		t.Fatalf("expected 192-byte RegistrationRecord (authority max 192), got %d", len(recordBytes))
	}
	if len(regExportKey) != 64 {
		t.Fatalf("expected 64-byte exportKey, got %d", len(regExportKey))
	}
	freeClientHandle(regHandle)
	if getSession(regHandle) != nil {
		t.Fatal("session was not removed after free")
	}

	// Store record on server identically to opaque_authority.go.
	storedRecord, err := deser.RegistrationRecord(recordBytes)
	if err != nil {
		t.Fatalf("server deserialize RegistrationRecord: %v", err)
	}
	clientRecord := &opaque.ClientRecord{
		RegistrationRecord:   storedRecord,
		CredentialIdentifier: credentialID,
	}

	// 2. Login with matching password and pinned server public key.
	loginHandle := newClientHandle()
	defer freeClientHandle(loginHandle)
	loginSession := getSession(loginHandle)

	ke1, err := loginSession.client.GenerateKE1(password)
	if err != nil {
		t.Fatalf("GenerateKE1: %v", err)
	}
	ke1Bytes := ke1.Serialize()
	if len(ke1Bytes) != 96 {
		t.Fatalf("expected 96-byte KE1 (authority max 96), got %d", len(ke1Bytes))
	}

	parsedKE1, err := deser.KE1(ke1Bytes)
	if err != nil {
		t.Fatalf("server deserialize KE1: %v", err)
	}
	ke2, srvOutput, err := srv.GenerateKE2(parsedKE1, clientRecord)
	if err != nil {
		t.Fatalf("server GenerateKE2: %v", err)
	}
	ke2Bytes := ke2.Serialize()
	if len(ke2Bytes) != 320 {
		t.Fatalf("expected 320-byte KE2, got %d", len(ke2Bytes))
	}

	parsedKE2, err := loginSession.deser.KE2(ke2Bytes)
	if err != nil {
		t.Fatalf("client deserialize KE2: %v", err)
	}
	// Pass pinned serverPubKey as serverIdentity — must match authority's Identity == PublicKeyBytes.
	ke3, _, loginExportKey, err := loginSession.client.GenerateKE3(parsedKE2, nil, serverPubKey)
	if err != nil {
		t.Fatalf("GenerateKE3 with pinned server key: %v", err)
	}
	ke3Bytes := ke3.Serialize()
	if len(ke3Bytes) != 64 {
		t.Fatalf("expected 64-byte KE3 (authority max 64), got %d", len(ke3Bytes))
	}
	if !bytes.Equal(loginExportKey, regExportKey) {
		t.Fatal("login exportKey does not match registration exportKey")
	}

	parsedKE3, err := deser.KE3(ke3Bytes)
	if err != nil {
		t.Fatalf("server deserialize KE3: %v", err)
	}
	if err := srv.LoginFinish(parsedKE3, srvOutput.ClientMAC); err != nil {
		t.Fatalf("server LoginFinish failed: %v", err)
	}

	// 3. Wrong password must fail client-side GenerateKE3.
	badHandle := newClientHandle()
	defer freeClientHandle(badHandle)
	badSession := getSession(badHandle)
	badKE1, err := badSession.client.GenerateKE1([]byte("wrong-password"))
	if err != nil {
		t.Fatalf("bad GenerateKE1: %v", err)
	}
	badKE2, _, err := srv.GenerateKE2(badKE1, clientRecord)
	if err != nil {
		t.Fatalf("server GenerateKE2 for bad password: %v", err)
	}
	if _, _, _, err := badSession.client.GenerateKE3(badKE2, nil, serverPubKey); err == nil {
		t.Fatal("expected GenerateKE3 to fail for wrong password")
	}

	// 4. Wrong pinned server public key must fail GenerateKE3.
	wrongPinHandle := newClientHandle()
	defer freeClientHandle(wrongPinHandle)
	wrongPinSession := getSession(wrongPinHandle)
	pinKE1, err := wrongPinSession.client.GenerateKE1(password)
	if err != nil {
		t.Fatalf("pin GenerateKE1: %v", err)
	}
	pinKE2, _, err := srv.GenerateKE2(pinKE1, clientRecord)
	if err != nil {
		t.Fatalf("server GenerateKE2 for pin check: %v", err)
	}
	wrongServerKey := make([]byte, len(serverPubKey))
	copy(wrongServerKey, serverPubKey)
	wrongServerKey[0] ^= 0xff
	if _, _, _, err := wrongPinSession.client.GenerateKE3(pinKE2, nil, wrongServerKey); err == nil {
		t.Fatal("expected GenerateKE3 to fail when pinned server key does not match")
	}
}
