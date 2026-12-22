package main

import (
	"encoding/binary"
	"encoding/hex"
	"errors"
)

const nativeBlockHeaderSize = 134
const nativeBlockHeaderVersion = 2

type nativeBlockHeader struct {
	prevID    string
	bits      uint32
	time      uint64
	nonce     uint64
	version   uint32
	size      uint64
	height    uint64
	txRoot    string
	stateRoot string
}

func decodeNativeBlockHeader(wire []byte) (nativeBlockHeader, error) {
	if len(wire) != nativeBlockHeaderSize {
		return nativeBlockHeader{}, errors.New("missing exact native header")
	}
	var timeBytes [8]byte
	copy(timeBytes[:], wire[36:42])
	return nativeBlockHeader{
		prevID:    hex.EncodeToString(wire[:32]),
		bits:      binary.LittleEndian.Uint32(wire[32:36]),
		time:      binary.LittleEndian.Uint64(timeBytes[:]),
		nonce:     binary.LittleEndian.Uint64(wire[42:50]),
		version:   binary.LittleEndian.Uint32(wire[50:54]),
		size:      binary.LittleEndian.Uint64(wire[54:62]),
		height:    binary.LittleEndian.Uint64(wire[62:70]),
		txRoot:    hex.EncodeToString(wire[70:102]),
		stateRoot: hex.EncodeToString(wire[102:134]),
	}, nil
}
