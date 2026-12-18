/** A minimal MVT reader: just the fields the tile tests assert on. */

export type Value = string | number | boolean;
export interface DecodedFeature {
  id?: number;
  properties: Record<string, Value>;
  type: 'Point' | 'LineString' | 'Polygon' | 'Unknown';
  /** Every vertex, in tile coordinates. */
  vertices: [number, number][];
}

const GEOMETRY_TYPES: DecodedFeature['type'][] = ['Unknown', 'Point', 'LineString', 'Polygon'];

/** A geometry's command stream as absolute vertices: MoveTo and LineTo carry zigzag deltas, ClosePath none. */
const decodeVertices = (commands: number[]): [number, number][] => {
  const zigzag = (value: number) => (value >>> 1) ^ -(value & 1);
  const vertices: [number, number][] = [];
  let x = 0;
  let y = 0;
  let index = 0;
  while (index < commands.length) {
    const command = commands[index++]!;
    if ((command & 0x7) === 7) continue;
    for (let count = command >> 3; count > 0; count -= 1) {
      x += zigzag(commands[index++]!);
      y += zigzag(commands[index++]!);
      vertices.push([x, y]);
    }
  }
  return vertices;
};

class Reader {
  position = 0;
  constructor(private readonly bytes: Buffer) {}
  get done() {
    return this.position >= this.bytes.length;
  }
  varint(): number {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = this.bytes[this.position++]!;
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
    } while (byte & 0x80);
    return result;
  }
  bytesField(): Buffer {
    const length = this.varint();
    const slice = this.bytes.subarray(this.position, this.position + length);
    this.position += length;
    return slice;
  }
  skip(wireType: number) {
    if (wireType === 0) this.varint();
    else if (wireType === 1) this.position += 8;
    else if (wireType === 2) this.bytesField();
    else if (wireType === 5) this.position += 4;
  }
}

const decodeValue = (bytes: Buffer): Value => {
  const reader = new Reader(bytes);
  const field = reader.varint() >> 3;
  if (field === 1) return reader.bytesField().toString('utf8');
  if (field === 2) return bytes.readFloatLE(reader.position);
  if (field === 3) return bytes.readDoubleLE(reader.position);
  if (field === 6) {
    const zigzag = reader.varint();
    return zigzag % 2 ? -(zigzag + 1) / 2 : zigzag / 2;
  }
  if (field === 7) return reader.varint() === 1;
  // int_value and uint_value
  return reader.varint();
};

/** The features of one layer, with their tags resolved to properties. */
export const decodeLayer = (mvt: Buffer, layerName: string): DecodedFeature[] => {
  const tile = new Reader(mvt);
  while (!tile.done) {
    const tag = tile.varint();
    if (tag >> 3 !== 3) {
      tile.skip(tag & 7);
      continue;
    }
    const layer = new Reader(tile.bytesField());
    let name = '';
    const keys: string[] = [];
    const values: Value[] = [];
    const raw: { id?: number; tags: number[] }[] = [];
    while (!layer.done) {
      const layerTag = layer.varint();
      const field = layerTag >> 3;
      if (field === 1) name = layer.bytesField().toString('utf8');
      else if (field === 3) keys.push(layer.bytesField().toString('utf8'));
      else if (field === 4) values.push(decodeValue(layer.bytesField()));
      else if (field === 2) {
        const feature = new Reader(layer.bytesField());
        const decoded: { id?: number; tags: number[]; type: number; commands: number[] } = { tags: [], type: 0, commands: [] };
        while (!feature.done) {
          const featureTag = feature.varint();
          if (featureTag >> 3 === 1) decoded.id = feature.varint();
          else if (featureTag >> 3 === 2) {
            const packed = new Reader(feature.bytesField());
            while (!packed.done) decoded.tags.push(packed.varint());
          } else if (featureTag >> 3 === 3) decoded.type = feature.varint();
          else if (featureTag >> 3 === 4) {
            const packed = new Reader(feature.bytesField());
            while (!packed.done) decoded.commands.push(packed.varint());
          } else feature.skip(featureTag & 7);
        }
        raw.push(decoded);
      } else layer.skip(layerTag & 7);
    }
    if (name === layerName) {
      return raw.map(({ id, tags, type, commands }) => {
        const properties: Record<string, Value> = {};
        for (let index = 0; index < tags.length; index += 2) {
          properties[keys[tags[index]!]!] = values[tags[index + 1]!]!;
        }
        return { ...(id === undefined ? {} : { id }), properties, type: GEOMETRY_TYPES[type]!, vertices: decodeVertices(commands) };
      });
    }
  }
  return [];
};
