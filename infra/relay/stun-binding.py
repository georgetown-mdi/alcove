#!/usr/bin/env python3
"""Ask a TURN server over TLS or UDP which address it sees this client at.

    stun-binding.py <host> <port> <server-name> [--cafile <file>] [--hold <seconds>] [--redact]
    stun-binding.py --udp <host> <port> [--allocate] [--redact]

Opens one TLS connection to <host>:<port> with <server-name> as its server name,
verifying the certificate against the system's authorities or --cafile, sends
one STUN Binding request (RFC 8489) with no credential, and prints the
XOR-MAPPED-ADDRESS of the answer: the client address the server took for this
connection. Through the relay's 443 front that is the address the PROXY header
gave coturn, so a loopback address means the header did not reach it.

Prints one line, "XOR-MAPPED-ADDRESS <address>:<port>", with " (loopback)"
after it for a loopback address. --redact prints a public address as <public>.
--hold keeps the connection open that many seconds after the answer.

--udp sends the Binding request in a datagram instead, again after each 2 s
without an answer, 3 times in all. With --allocate the request is a TURN
Allocate (RFC 8656) with no credential, which the server must refuse with
error 401 in an answer holding no SOFTWARE attribute, and the line printed
says what it answered.

Exit status: 0 for an answer naming an address outside loopback, 5 for one
naming a loopback address, 2 when the connection or the TLS handshake failed or
the datagram could not be sent, 3 when no answer came in time, and 4 for an
answer that is not a Binding success holding an XOR-MAPPED-ADDRESS. With
--allocate: 0 for the refusal above, 6 for an answer holding a SOFTWARE
attribute that is not a success, 7 for an Allocate success, 3 and 2 as above,
and 4 for any other answer.

Python 3.9 standard library only: the version Amazon Linux 2023 ships.
"""

import ipaddress
import os
import socket
import ssl
import struct
import sys
import time

MAGIC_COOKIE = 0x2112A442
BINDING_REQUEST = 0x0001
BINDING_SUCCESS = 0x0101
ALLOCATE_REQUEST = 0x0003
ALLOCATE_SUCCESS = 0x0103
ALLOCATE_ERROR = 0x0113
ERROR_CODE = 0x0009
REQUESTED_TRANSPORT = 0x0019
SOFTWARE = 0x8022
XOR_MAPPED_ADDRESS = 0x0020
ANSWER_TIMEOUT_SECONDS = 15
# A datagram can be lost. Arbitrary working values.
UDP_ATTEMPTS = 3
UDP_ATTEMPT_SECONDS = 2


class ProbeError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def parse_arguments(argv):
    usage = (
        "usage: stun-binding.py <host> <port> <server-name> [--cafile <file>] [--hold <seconds>] [--redact]\n"
        "       stun-binding.py --udp <host> <port> [--allocate] [--redact]"
    )
    positional = []
    options = {"cafile": None, "hold": 0, "redact": False, "udp": False, "allocate": False}
    index = 0
    while index < len(argv):
        argument = argv[index]
        if argument in ("--redact", "--udp", "--allocate"):
            options[argument[2:]] = True
        elif argument in ("--cafile", "--hold"):
            if index + 1 >= len(argv):
                raise ProbeError(64, usage)
            index += 1
            options[argument[2:]] = argv[index]
        elif argument.startswith("--"):
            raise ProbeError(64, usage)
        else:
            positional.append(argument)
        index += 1
    if options["udp"]:
        if options["cafile"] is not None or options["hold"] != 0:
            raise ProbeError(64, usage)
    elif options["allocate"]:
        raise ProbeError(64, usage)
    names = 2 if options["udp"] else 3
    if len(positional) != names or not positional[1].isdigit() or not 0 < int(positional[1]) < 65536:
        raise ProbeError(64, usage)
    if not str(options["hold"]).isdigit():
        raise ProbeError(64, "--hold takes a whole number of seconds")
    options["hold"] = int(options["hold"])
    host, port = positional[:2]
    server_name = None if options["udp"] else positional[2]
    return host, int(port), server_name, options


def read_exactly(connection, count):
    data = b""
    while len(data) < count:
        chunk = connection.recv(count - len(data))
        if not chunk:
            raise ProbeError(3, "the server closed the connection before it answered")
        data += chunk
    return data


def stun_request(message_type, attributes=b""):
    """A request and the transaction id its answer must hold."""
    transaction_id = os.urandom(12)
    header = struct.pack("!HHI", message_type, len(attributes), MAGIC_COOKIE)
    return header + transaction_id + attributes, transaction_id


def answer_type(message, transaction_id):
    """The message type of a whole STUN answer to this request."""
    if len(message) >= 20:
        message_type, length, cookie = struct.unpack("!HHI", message[:8])
        if cookie == MAGIC_COOKIE and message[8:20] == transaction_id and len(message) == 20 + length:
            return message_type
    raise ProbeError(4, "the answer is not a STUN answer to this request")


def answer_attributes(message):
    """Each attribute of a message, as its type and value."""
    offset = 20
    while offset + 4 <= len(message):
        attribute_type, length = struct.unpack("!HH", message[offset : offset + 4])
        value = message[offset + 4 : offset + 4 + length]
        if len(value) < length:
            raise ProbeError(4, "the answer holds a truncated attribute")
        yield attribute_type, value
        offset += 4 + (length + 3) // 4 * 4


def mapped_address(message, transaction_id):
    """The address and port of the message's XOR-MAPPED-ADDRESS attribute."""
    for attribute_type, value in answer_attributes(message):
        length = len(value)
        if attribute_type == XOR_MAPPED_ADDRESS and length >= 4:
            family = value[1]
            port = struct.unpack("!H", value[2:4])[0] ^ (MAGIC_COOKIE >> 16)
            mask = struct.pack("!I", MAGIC_COOKIE) + transaction_id
            if family == 0x01 and length == 8:
                packed = bytes(byte ^ mask[i] for i, byte in enumerate(value[4:8]))
            elif family == 0x02 and length == 20:
                packed = bytes(byte ^ mask[i] for i, byte in enumerate(value[4:20]))
            else:
                raise ProbeError(4, "the XOR-MAPPED-ADDRESS has an unknown family or length")
            return ipaddress.ip_address(packed), port
    raise ProbeError(4, "the answer holds no XOR-MAPPED-ADDRESS")


def is_loopback(address):
    mapped = getattr(address, "ipv4_mapped", None)
    return address.is_loopback or (mapped is not None and mapped.is_loopback)


def shown(address, redact):
    if redact and address.is_global:
        return "<public>"
    if address.version == 6:
        mapped = address.ipv4_mapped
        return "[::ffff:%s]" % mapped if mapped is not None else "[%s]" % address
    return str(address)


def print_mapped(message, transaction_id, redact):
    """Prints the address a Binding answer names and returns the exit status."""
    message_type = answer_type(message, transaction_id)
    if message_type != BINDING_SUCCESS:
        raise ProbeError(4, "the answer is message type 0x%04x, not a Binding success" % message_type)
    address, mapped_port = mapped_address(message, transaction_id)
    loopback = is_loopback(address)
    print(
        "XOR-MAPPED-ADDRESS %s:%d%s" % (shown(address, redact), mapped_port, " (loopback)" if loopback else ""),
        flush=True,
    )
    return 5 if loopback else 0


def probe(host, port, server_name, options):
    context = ssl.create_default_context(cafile=options["cafile"])
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    try:
        raw = socket.create_connection((host, port), timeout=ANSWER_TIMEOUT_SECONDS)
    except OSError as error:
        raise ProbeError(2, "could not connect to %s:%d: %s" % (host, port, error))
    try:
        connection = context.wrap_socket(raw, server_hostname=server_name)
    except (OSError, ssl.SSLError) as error:
        raw.close()
        raise ProbeError(2, "the TLS handshake with %s:%d failed: %s" % (host, port, error))
    with connection:
        request, transaction_id = stun_request(BINDING_REQUEST)
        try:
            connection.sendall(request)
            header = read_exactly(connection, 20)
            body = read_exactly(connection, struct.unpack("!H", header[2:4])[0])
        except socket.timeout:
            raise ProbeError(3, "no answer within %d s" % ANSWER_TIMEOUT_SECONDS)
        except OSError as error:
            raise ProbeError(3, "the connection ended before the server answered: %s" % error)
        status = print_mapped(header + body, transaction_id, options["redact"])
        time.sleep(options["hold"])
    return status


def udp_answer(host, port, request):
    """The first datagram the server answers the request with."""
    try:
        family, kind, protocol, _, address = socket.getaddrinfo(host, port, type=socket.SOCK_DGRAM)[0]
        connection = socket.socket(family, kind, protocol)
        connection.connect(address)
    except OSError as error:
        raise ProbeError(2, "could not send to %s:%d over UDP: %s" % (host, port, error))
    refusal = ""
    sent = False
    with connection:
        for _ in range(UDP_ATTEMPTS):
            deadline = time.monotonic() + UDP_ATTEMPT_SECONDS
            try:
                connection.settimeout(UDP_ATTEMPT_SECONDS)
                connection.send(request)
                sent = True
                return connection.recv(65535)
            except socket.timeout:
                pass
            except OSError as error:
                # An ICMP refusal arrives at once; the next attempt still waits its turn.
                refusal = ": %s" % error
                time.sleep(max(0, deadline - time.monotonic()))
    if not sent:
        raise ProbeError(2, "could not send to %s:%d over UDP%s" % (host, port, refusal))
    raise ProbeError(3,"no answer to %d datagrams sent to %s:%d%s" % (UDP_ATTEMPTS, host, port, refusal))


def probe_udp(host, port, options):
    request, transaction_id = stun_request(BINDING_REQUEST)
    return print_mapped(udp_answer(host, port, request), transaction_id, options["redact"])


def probe_allocate(host, port):
    # Protocol 17, UDP, and three reserved bytes (RFC 8656).
    transport = struct.pack("!HHB3x", REQUESTED_TRANSPORT, 4, 17)
    request, transaction_id = stun_request(ALLOCATE_REQUEST, transport)
    message = udp_answer(host, port, request)
    message_type = answer_type(message, transaction_id)
    if message_type == ALLOCATE_SUCCESS:
        print("the Allocate with no credential succeeded")
        return 7
    attributes = dict(answer_attributes(message))
    code = attributes.get(ERROR_CODE, b"")
    number = (code[2] & 0x07) * 100 + code[3] if len(code) >= 4 else None
    if message_type == ALLOCATE_ERROR and number is not None:
        answered = "error %d" % number
    else:
        answered = "message type 0x%04x" % message_type
    if SOFTWARE in attributes:
        print("the server answered %s with a SOFTWARE attribute" % answered)
        return 6
    if answered != "error 401":
        raise ProbeError(4, "the server answered %s, not error 401" % answered)
    print("the server answered error 401 with no SOFTWARE attribute")
    return 0


def main(argv):
    try:
        host, port, server_name, options = parse_arguments(argv)
        if options["allocate"]:
            return probe_allocate(host, port)
        if options["udp"]:
            return probe_udp(host, port, options)
        return probe(host, port, server_name, options)
    except ProbeError as error:
        print(error, file=sys.stderr)
        return error.status


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
