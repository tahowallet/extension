/* eslint-disable no-bitwise -- decoding binary formats */
import { readdirSync, readFileSync } from "fs"
import path from "path"

/** This many consecutive words of a phrase count as a trace of it. */
const TRACE_WORDS = 3

const TABLE_MAGIC = Buffer.from("57fb808b247547db", "hex")
const SNAPPY_BLOCK = 1

function readVarint(buffer: Buffer, start: number): [number, number] {
  let value = 0
  let scale = 1
  let position = start

  for (;;) {
    const byte = buffer[position]
    position += 1
    value += (byte & 0x7f) * scale
    scale *= 128

    if (byte < 0x80) {
      return [value, position]
    }
  }
}

function snappyUncompress(compressed: Buffer): Buffer {
  const [length, start] = readVarint(compressed, 0)
  const output = Buffer.alloc(length)
  let position = start
  let written = 0

  while (position < compressed.length) {
    const tag = compressed[position]
    position += 1

    if ((tag & 3) === 0) {
      let literalLength = (tag >> 2) + 1
      if (literalLength > 60) {
        const sizeBytes = literalLength - 60
        literalLength = compressed.readUIntLE(position, sizeBytes) + 1
        position += sizeBytes
      }

      compressed.copy(output, written, position, position + literalLength)
      position += literalLength
      written += literalLength
    } else {
      let copyLength: number
      let offset: number

      if ((tag & 3) === 1) {
        copyLength = ((tag >> 2) & 7) + 4
        offset = ((tag >> 5) << 8) | compressed[position]
        position += 1
      } else if ((tag & 3) === 2) {
        copyLength = (tag >> 2) + 1
        offset = compressed.readUInt16LE(position)
        position += 2
      } else {
        copyLength = (tag >> 2) + 1
        offset = compressed.readUInt32LE(position)
        position += 4
      }

      // Copies may overlap their own output.
      for (let i = 0; i < copyLength; i += 1) {
        output[written] = output[written - offset]
        written += 1
      }
    }
  }

  return output
}

function readBlock(table: Buffer, offset: number, size: number): Buffer {
  const contents = table.subarray(offset, offset + size)

  return table[offset + size] === SNAPPY_BLOCK
    ? snappyUncompress(contents)
    : contents
}

/**
 * Returns the uncompressed data blocks of a LevelDB table file. Chromium
 * compresses them, so a plain search can miss their text.
 */
function levelDBTableBlocks(table: Buffer): Buffer[] {
  if (
    table.length < 48 ||
    !table.subarray(table.length - 8).equals(TABLE_MAGIC)
  ) {
    return []
  }

  const footer = table.subarray(table.length - 48)
  const [, afterMetaOffset] = readVarint(footer, 0)
  const [, afterMetaSize] = readVarint(footer, afterMetaOffset)
  const [indexOffset, afterIndexOffset] = readVarint(footer, afterMetaSize)
  const [indexSize] = readVarint(footer, afterIndexOffset)

  const index = readBlock(table, indexOffset, indexSize)
  const restartCount = index.readUInt32LE(index.length - 4)
  const entriesEnd = index.length - 4 - 4 * restartCount

  const blocks: Buffer[] = []
  let position = 0

  while (position < entriesEnd) {
    const [, afterShared] = readVarint(index, position)
    const [keyLength, afterKeyLength] = readVarint(index, afterShared)
    const [valueLength, afterValueLength] = readVarint(index, afterKeyLength)
    const valueStart = afterValueLength + keyLength

    const [blockOffset, afterBlockOffset] = readVarint(index, valueStart)
    const [blockSize] = readVarint(index, afterBlockOffset)
    blocks.push(readBlock(table, blockOffset, blockSize))

    position = valueStart + valueLength
  }

  return blocks
}

function listFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)

    if (entry.isDirectory()) {
      return listFiles(entryPath)
    }

    return entry.isFile() ? [entryPath] : []
  })
}

function searchableTexts(file: string): string[] {
  const contents = readFileSync(file)
  let tableBlocks: Buffer[] = []

  try {
    tableBlocks = levelDBTableBlocks(contents)
  } catch {
    // Not a readable table, so only the plain search applies.
  }

  return [
    contents,
    // With null bytes dropped, UTF-16 text reads as plain text.
    contents.filter((byte) => byte !== 0),
    ...tableBlocks,
  ].map((buffer) => Buffer.from(buffer).toString("latin1"))
}

/**
 * Matches consecutive words of the phrase however they are separated:
 * spaces, JSON, or escaped JSON.
 */
function traceMatcher(phrase: string): RegExp {
  const words = phrase.trim().split(/\s+/)
  const traces = words
    .slice(0, Math.max(1, words.length - TRACE_WORDS + 1))
    .map((_, index) =>
      words.slice(index, index + TRACE_WORDS).join("[^a-z]{1,6}"),
    )

  return new RegExp(traces.join("|"))
}

/**
 * Returns the files in the directory that hold part of one of the recovery
 * phrases, as relative paths.
 */
export default function findRecoveryPhraseTraces(
  directory: string,
  phrases: string[],
): string[] {
  if (phrases.length === 0) {
    return []
  }

  const matchers = phrases.map(traceMatcher)

  return listFiles(directory)
    .filter((file) =>
      searchableTexts(file).some((text) =>
        matchers.some((matcher) => matcher.test(text)),
      ),
    )
    .map((file) => path.relative(directory, file))
}
