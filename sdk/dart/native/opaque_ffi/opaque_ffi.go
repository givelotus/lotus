// Package main exposes a minimal, memory-safe C-ABI wrapper around
// github.com/bytemare/opaque using the exact RFC 9807 configuration used by
// web/lotus-net/hosting/members/go/opaque_authority.go:
//   - OPRF: Ristretto255-SHA512
//   - AKE:  Ristretto255-SHA512
//   - KDF:  HKDF-SHA512
//   - MAC:  HMAC-SHA512
//   - Hash: SHA-512
//   - KSF:  Argon2id (t=3, m=65536 KiB, p=4) — matches @serenity-kit/opaque "memory-constrained"
//   - Context: empty (nil)
//
// No Go pointers cross the C boundary: client instances are referenced via
// opaque uint64 handles stored in a mutex-protected table, and output buffers
// are C-allocated and must be freed via lotus_opaque_free_buffer.
package main

/*
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
*/
import "C"

import (
	"crypto/subtle"
	"sync"
	"sync/atomic"
	"unsafe"

	"github.com/bytemare/opaque"
)

const (
	// Status codes returned across the C-ABI boundary.
	statusOK                = 0
	statusInvalidHandle     = -1
	statusInvalidArgument   = -2
	statusProtocolError     = -3
	statusServerKeyMismatch = -4
	statusInternalError     = -5

	// Suite identifier matching opaque.DefaultConfiguration() in bytemare/opaque v0.18.0
	// and @serenity-kit/opaque v1.1.0 with keyStretching="memory-constrained".
	suiteIdentifier = "RFC9807-Ristretto255-SHA512-Argon2id-m65536-t3-p4"
)

type clientSession struct {
	mu     sync.Mutex
	client *opaque.Client
	deser  *opaque.Deserializer
}

var (
	sessionsMu sync.RWMutex
	sessions   = make(map[uint64]*clientSession)
	nextHandle atomic.Uint64
)

func getSession(handle uint64) *clientSession {
	sessionsMu.RLock()
	defer sessionsMu.RUnlock()
	return sessions[handle]
}

func copyBytesToC(src []byte, outPtr **C.uint8_t, outLen *C.size_t) C.int32_t {
	if outPtr == nil || outLen == nil {
		return statusInvalidArgument
	}
	if len(src) == 0 {
		*outPtr = nil
		*outLen = 0
		return statusOK
	}
	ptr := C.malloc(C.size_t(len(src)))
	if ptr == nil {
		return statusInternalError
	}
	C.memcpy(ptr, unsafe.Pointer(&src[0]), C.size_t(len(src)))
	*outPtr = (*C.uint8_t)(ptr)
	*outLen = C.size_t(len(src))
	return statusOK
}

func copyBytesFromC(ptr *C.uint8_t, length C.size_t) []byte {
	if ptr == nil || length == 0 {
		return nil
	}
	return C.GoBytes(unsafe.Pointer(ptr), C.int(length))
}

func zeroBytes(b []byte) {
	for i := range b {
		b[i] = 0
	}
}

//export lotus_opaque_config_id
func lotus_opaque_config_id() *C.char {
	return C.CString(suiteIdentifier)
}

//export lotus_opaque_alloc_buffer
func lotus_opaque_alloc_buffer(length C.size_t) *C.uint8_t {
	if length == 0 {
		return nil
	}
	return (*C.uint8_t)(C.calloc(1, length))
}

//export lotus_opaque_free_buffer
func lotus_opaque_free_buffer(ptr *C.uint8_t, length C.size_t) {
	if ptr == nil {
		return
	}
	if length > 0 {
		C.memset(unsafe.Pointer(ptr), 0, length)
	}
	C.free(unsafe.Pointer(ptr))
}

//export lotus_opaque_free_string
func lotus_opaque_free_string(ptr *C.char) {
	if ptr != nil {
		C.free(unsafe.Pointer(ptr))
	}
}

func newClientHandle() uint64 {
	cfg := opaque.DefaultConfiguration()
	client, err := cfg.Client()
	if err != nil {
		return 0
	}
	deser, err := cfg.Deserializer()
	if err != nil {
		return 0
	}
	handle := nextHandle.Add(1)
	sessionsMu.Lock()
	sessions[handle] = &clientSession{
		client: client,
		deser:  deser,
	}
	sessionsMu.Unlock()
	return handle
}

func freeClientHandle(handle uint64) {
	if handle == 0 {
		return
	}
	sessionsMu.Lock()
	s := sessions[handle]
	delete(sessions, handle)
	sessionsMu.Unlock()
	if s != nil {
		s.mu.Lock()
		s.client.ClearState()
		s.mu.Unlock()
	}
}

//export lotus_opaque_client_new
func lotus_opaque_client_new() C.uint64_t {
	return C.uint64_t(newClientHandle())
}

//export lotus_opaque_client_free
func lotus_opaque_client_free(handle C.uint64_t) {
	freeClientHandle(uint64(handle))
}

//export lotus_opaque_register_start
func lotus_opaque_register_start(
	handle C.uint64_t,
	password *C.uint8_t,
	passwordLen C.size_t,
	outRequest **C.uint8_t,
	outRequestLen *C.size_t,
) C.int32_t {
	if outRequest == nil || outRequestLen == nil || password == nil || passwordLen == 0 {
		return statusInvalidArgument
	}
	s := getSession(uint64(handle))
	if s == nil {
		return statusInvalidHandle
	}
	pw := copyBytesFromC(password, passwordLen)
	defer zeroBytes(pw)

	s.mu.Lock()
	defer s.mu.Unlock()

	req, err := s.client.RegistrationInit(pw)
	if err != nil {
		return statusProtocolError
	}
	raw := req.Serialize()
	return copyBytesToC(raw, outRequest, outRequestLen)
}

//export lotus_opaque_register_finish
func lotus_opaque_register_finish(
	handle C.uint64_t,
	response *C.uint8_t,
	responseLen C.size_t,
	expectedServerPubKey *C.uint8_t,
	expectedServerPubKeyLen C.size_t,
	outRecord **C.uint8_t,
	outRecordLen *C.size_t,
	outExportKey **C.uint8_t,
	outExportKeyLen *C.size_t,
	outServerPubKey **C.uint8_t,
	outServerPubKeyLen *C.size_t,
) C.int32_t {
	if response == nil || responseLen == 0 ||
		outRecord == nil || outRecordLen == nil ||
		outExportKey == nil || outExportKeyLen == nil ||
		outServerPubKey == nil || outServerPubKeyLen == nil {
		return statusInvalidArgument
	}
	s := getSession(uint64(handle))
	if s == nil {
		return statusInvalidHandle
	}
	respBytes := copyBytesFromC(response, responseLen)
	expectedKey := copyBytesFromC(expectedServerPubKey, expectedServerPubKeyLen)

	s.mu.Lock()
	defer s.mu.Unlock()

	resp, err := s.deser.RegistrationResponse(respBytes)
	if err != nil {
		return statusProtocolError
	}
	if len(expectedKey) > 0 && subtle.ConstantTimeCompare(resp.ServerPublicKey, expectedKey) != 1 {
		return statusServerKeyMismatch
	}
	record, exportKey, err := s.client.RegistrationFinalize(resp, nil, nil)
	if err != nil {
		return statusProtocolError
	}
	defer zeroBytes(exportKey)

	recordBytes := record.Serialize()
	if rc := copyBytesToC(recordBytes, outRecord, outRecordLen); rc != statusOK {
		return rc
	}
	if rc := copyBytesToC(exportKey, outExportKey, outExportKeyLen); rc != statusOK {
		lotus_opaque_free_buffer(*outRecord, *outRecordLen)
		*outRecord = nil
		*outRecordLen = 0
		return rc
	}
	if rc := copyBytesToC(resp.ServerPublicKey, outServerPubKey, outServerPubKeyLen); rc != statusOK {
		lotus_opaque_free_buffer(*outRecord, *outRecordLen)
		lotus_opaque_free_buffer(*outExportKey, *outExportKeyLen)
		*outRecord = nil
		*outRecordLen = 0
		*outExportKey = nil
		*outExportKeyLen = 0
		return rc
	}
	return statusOK
}

//export lotus_opaque_login_start
func lotus_opaque_login_start(
	handle C.uint64_t,
	password *C.uint8_t,
	passwordLen C.size_t,
	outKE1 **C.uint8_t,
	outKE1Len *C.size_t,
) C.int32_t {
	if outKE1 == nil || outKE1Len == nil || password == nil || passwordLen == 0 {
		return statusInvalidArgument
	}
	s := getSession(uint64(handle))
	if s == nil {
		return statusInvalidHandle
	}
	pw := copyBytesFromC(password, passwordLen)
	defer zeroBytes(pw)

	s.mu.Lock()
	defer s.mu.Unlock()

	ke1, err := s.client.GenerateKE1(pw)
	if err != nil {
		return statusProtocolError
	}
	raw := ke1.Serialize()
	return copyBytesToC(raw, outKE1, outKE1Len)
}

//export lotus_opaque_login_finish
func lotus_opaque_login_finish(
	handle C.uint64_t,
	ke2Ptr *C.uint8_t,
	ke2Len C.size_t,
	expectedServerPubKey *C.uint8_t,
	expectedServerPubKeyLen C.size_t,
	outKE3 **C.uint8_t,
	outKE3Len *C.size_t,
	outExportKey **C.uint8_t,
	outExportKeyLen *C.size_t,
) C.int32_t {
	if ke2Ptr == nil || ke2Len == 0 ||
		outKE3 == nil || outKE3Len == nil ||
		outExportKey == nil || outExportKeyLen == nil {
		return statusInvalidArgument
	}
	s := getSession(uint64(handle))
	if s == nil {
		return statusInvalidHandle
	}
	ke2Bytes := copyBytesFromC(ke2Ptr, ke2Len)
	expectedKey := copyBytesFromC(expectedServerPubKey, expectedServerPubKeyLen)

	s.mu.Lock()
	defer s.mu.Unlock()

	ke2, err := s.deser.KE2(ke2Bytes)
	if err != nil {
		return statusProtocolError
	}
	// When expectedServerPubKey is supplied, pass it as serverIdentity.
	// In opaque_authority.go, server material always sets Identity == PublicKeyBytes,
	// so passing expectedKey produces identical envelope auth & AKE MACs when
	// the server matches and fails authentication when it does not.
	var serverIdentity []byte
	if len(expectedKey) > 0 {
		serverIdentity = expectedKey
	}
	ke3, sessionKey, exportKey, err := s.client.GenerateKE3(ke2, nil, serverIdentity)
	zeroBytes(sessionKey)
	if err != nil {
		zeroBytes(exportKey)
		if len(expectedKey) > 0 {
			// Distinguish server key mismatch from wrong password only if needed;
			// either way authentication fails closed.
			return statusProtocolError
		}
		return statusProtocolError
	}
	defer zeroBytes(exportKey)

	ke3Bytes := ke3.Serialize()
	if rc := copyBytesToC(ke3Bytes, outKE3, outKE3Len); rc != statusOK {
		return rc
	}
	if rc := copyBytesToC(exportKey, outExportKey, outExportKeyLen); rc != statusOK {
		lotus_opaque_free_buffer(*outKE3, *outKE3Len)
		*outKE3 = nil
		*outKE3Len = 0
		return rc
	}
	return statusOK
}

func main() {}
