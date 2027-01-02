package main

import (
	"bufio"
	"encoding/binary"
	"errors"
	"io"

	"google.golang.org/protobuf/encoding/protowire"
)

var errProtoStream = errors.New("malformed protobuf message")

// protoStream reads a protobuf message field by field, so that only the field
// in hand is in memory.
type protoStream struct {
	r  *bufio.Reader
	at int64
}

func (s *protoStream) ReadByte() (byte, error) {
	b, err := s.r.ReadByte()
	if err == nil {
		s.at++
	}
	return b, err
}

func (s *protoStream) skip(n int64) error {
	skipped, err := io.CopyN(io.Discard, s.r, n)
	s.at += skipped
	return noEOF(err)
}

// bytes reads the field in hand, which has size bytes.
func (s *protoStream) bytes(size uint64, limit int) ([]byte, error) {
	if size > uint64(limit) {
		return nil, errors.New("protobuf field too long")
	}
	raw := make([]byte, size)
	n, err := io.ReadFull(s.r, raw)
	s.at += int64(n)
	return raw, noEOF(err)
}

// fields calls visit for each field of a message of size bytes, or of the rest
// of the stream if size is negative. value is the number of a varint field and
// the size of a length-delimited one. visit reads the latter's bytes, or leaves
// all of them to be skipped. Fields of a fixed width are always skipped.
func (s *protoStream) fields(size int64, visit func(field protowire.Number, value uint64) error) error {
	end := s.at + size
	for size < 0 || s.at < end {
		tag, err := binary.ReadUvarint(s)
		if size < 0 && err == io.EOF {
			return nil
		}
		if err != nil {
			return noEOF(err)
		}
		field, kind := protowire.DecodeTag(tag)
		switch kind {
		case protowire.VarintType, protowire.BytesType:
			value, err := binary.ReadUvarint(s)
			if err != nil {
				return noEOF(err)
			}
			start, length := s.at, int64(0)
			if kind == protowire.BytesType {
				length = int64(value)
				if length < 0 || (size >= 0 && length > end-start) {
					return errProtoStream
				}
			}
			if err := visit(field, value); err != nil {
				return err
			}
			if s.at == start {
				if err := s.skip(length); err != nil {
					return err
				}
			} else if s.at != start+length {
				return errProtoStream
			}
		case protowire.Fixed32Type, protowire.Fixed64Type:
			width := int64(4)
			if kind == protowire.Fixed64Type {
				width = 8
			}
			if err := s.skip(width); err != nil {
				return err
			}
		default:
			return errProtoStream
		}
	}
	if s.at != end && size >= 0 {
		return errProtoStream
	}
	return nil
}

// noEOF reports an end inside a message as the error it is.
func noEOF(err error) error {
	if err == io.EOF {
		return io.ErrUnexpectedEOF
	}
	return err
}
