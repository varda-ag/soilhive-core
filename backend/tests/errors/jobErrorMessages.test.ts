import { describe, it, expect } from '@jest/globals';
import { JobError } from '../../src/errors/JobError';
import {
  INTERRUPTION_MESSAGES,
  JOB_ERROR_MESSAGES,
  outputMessage,
  translateJobError,
  translateQueueMessage,
  UNEXPECTED_JOB_ERROR_CODE,
} from '../../src/errors/jobErrorMessages';

describe('JobError', () => {
  it('stores detail when provided', () => {
    const err = new JobError('BL_RECORD_WRITE_FAILED', {}, 'duplicate key value');
    expect(err.detail).toBe('duplicate key value');
  });

  it('detail is undefined when omitted', () => {
    const err = new JobError('BL_RECORD_WRITE_FAILED');
    expect(err.detail).toBeUndefined();
  });
});

describe('translateQueueMessage', () => {
  // pg-boss writes these from a maintenance query, so no application code runs and nothing lands
  // in data.errors. They reach the client through `message` and must already be readable there.
  it.each([
    'job heartbeat timeout',
    'pg-boss shut down while active',
    'perJobResults handler must resolve with an array of job results',
    'job timed out',
    'handler execution exceeded 86399s',
  ])('replaces the raw queue string %s', raw => {
    const result = translateQueueMessage(raw);
    expect(result).not.toBe(raw);
    expect(result).toMatch(/job/i);
  });

  it.each(['pg-boss shut down while active', 'perJobResults handler must resolve with an array of job results'])(
    'shows %s the same way as a heartbeat timeout: both are an Interruption',
    raw => {
      expect(translateQueueMessage(raw)).toBe(translateQueueMessage('job heartbeat timeout'));
    },
  );

  it('shows an expiry the same way whether the monitor or the live worker ended the job', () => {
    expect(translateQueueMessage('handler execution exceeded 86399s')).toBe(translateQueueMessage('job timed out'));
  });

  it('leaves anything that is not a reap message untouched', () => {
    expect(translateQueueMessage('ENOENT: no such file or directory')).toBe('ENOENT: no such file or directory');
  });
});

describe('outputMessage', () => {
  it.each([
    ['a serialized Error', { name: 'Error', message: 'boom' }, 'boom'],
    ["the monitor's nested message", { value: { message: 'job heartbeat timeout' } }, 'job heartbeat timeout'],
    ["a shutdown's plain string", { value: 'pg-boss shut down while active' }, 'pg-boss shut down while active'],
  ])('reads %s', (_, output, expected) => {
    expect(outputMessage(output)).toBe(expected);
  });

  it.each([null, undefined, {}, { value: { other: 1 } }, { message: 42 }])('returns undefined for %p', output => {
    expect(outputMessage(output)).toBeUndefined();
  });

  it('names only Interruptions as retryable, never an expiry', () => {
    expect(INTERRUPTION_MESSAGES).toEqual([
      'job heartbeat timeout',
      'pg-boss shut down while active',
      'perJobResults handler must resolve with an array of job results',
    ]);
  });
});

describe('translateJobError', () => {
  // Read from the map itself so a newly added code is covered without touching this file
  const DEFINED_CODES = Object.keys(JOB_ERROR_MESSAGES);

  it.each(DEFINED_CODES)('returns non-empty message and actions for %s', code => {
    const result = translateJobError(code);
    expect(result.message).toBeTruthy();
    expect(result.actions.length).toBeGreaterThan(0);
    result.actions.forEach(a => expect(a).toBeTruthy());
  });

  it('resolves the code recorded for an unmapped failure to the fallback', () => {
    // UNEXPECTED_JOB_ERROR_CODE is deliberately absent from JOB_ERROR_MESSAGES: the useful text is
    // the raw one carried in the error's detail, and this only has to say something.
    expect(translateJobError(UNEXPECTED_JOB_ERROR_CODE)).toEqual(translateJobError('SOME_CODE_THAT_IS_NOT_DEFINED'));
  });

  it('returns a generic fallback for an unknown code', () => {
    const result = translateJobError('UNKNOWN_CODE');
    expect(result.message).toBeTruthy();
    expect(result.actions.length).toBeGreaterThan(0);
  });

  it('interpolates the count and the limit in EX_XLSX_TOO_MANY_RECORDS', () => {
    const result = translateJobError('EX_XLSX_TOO_MANY_RECORDS', { record_count: '1,536,173', max_records: '300,000' });
    expect(result.message).toBe('Your selection contains 1,536,173 records, more than the 300,000 Excel limit.');
    // The remedy has to name a format that has no such limit, not just the limit that was hit.
    expect(result.actions[0]).toContain('CSV');
  });

  it('interpolates the area and the limit in EX_AREA_LIMIT_EXCEEDED', () => {
    const result = translateJobError('EX_AREA_LIMIT_EXCEEDED', { area_km2: '1,250.5', max_area_km2: '1,000' });
    expect(result.message).toBe('Your area of interest covers 1,250.5 km², more than the 1,000 km² allowed per export.');
  });

  it('interpolates the count and the limit in EX_OBSERVATION_LIMIT_EXCEEDED', () => {
    const result = translateJobError('EX_OBSERVATION_LIMIT_EXCEEDED', { record_count: '600,000', max_records: '500,000' });
    expect(result.message).toBe('Your selection contains 600,000 records, more than the 500,000 allowed per export.');
  });

  it('interpolates field and issue params in BL_RECORD_VALIDATION_FAILED', () => {
    const result = translateJobError('BL_RECORD_VALIDATION_FAILED', { field: 'geometry', issue: 'must be object' });
    expect(result.message).toBe("A record was rejected because field 'geometry' must be object.");
    expect(result.actions[0]).toContain("'geometry'");
  });

  it('interpolates the offending field, its value and the ceiling in RL_INVALID_DEPTH', () => {
    const result = translateJobError('RL_INVALID_DEPTH', {
      file_name: 'soil.tif',
      band: '2',
      field: 'max depth',
      value: '50000',
      limit: '5000',
    });
    expect(result.message).toBe(
      "Band 2 of 'soil.tif' declares a max depth of 50000, which is not a whole number of centimetres from 0 to 5000.",
    );
    expect(result.actions[0]).toContain('from 0 to 5000');
  });

  it('interpolates both depths in RL_INVALID_DEPTH_RANGE', () => {
    const result = translateJobError('RL_INVALID_DEPTH_RANGE', {
      file_name: 'soil.tif',
      band: '1',
      min_depth: '30',
      max_depth: '10',
    });
    expect(result.message).toBe("Band 1 of 'soil.tif' declares a min depth of 30, which is not less than its max depth of 10.");
  });

  it('fallback differs from any defined message to confirm it is truly generic', () => {
    const fallback = translateJobError('UNKNOWN_CODE');
    for (const code of DEFINED_CODES) {
      const defined = translateJobError(code);
      expect(fallback.message).not.toBe(defined.message);
    }
  });
});
