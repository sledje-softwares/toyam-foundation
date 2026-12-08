import { describe, expect, it } from 'vitest';
import { photoCountText } from './caseScreen';
import { taskDoneGate, uploadCountFor, taskDoneOutcome } from './taskDone';

describe('D82 task done gate', () => {
  it('is open when a file reached the server or the count is unknown', () => {
    expect(taskDoneGate(2, 0).disabled).toBe(false);
    expect(taskDoneGate(null, 0).disabled).toBe(false);
  });
  it('asks for a first photo, or says files are waiting', () => {
    expect(taskDoneGate(0, 0)).toEqual({ disabled: true, hint: 'Send at least one photo first' });
    expect(taskDoneGate(0, 3).hint).toBe('Waiting for 3 files to send');
    expect(taskDoneGate(0, 1).hint).toBe('Waiting for 1 file to send');
  });
  it('explains the server refusal', () => {
    const o = taskDoneOutcome({ code: 'P0001', message: 'no_files_on_task: Send at least one photo' }, 1);
    expect(o.kind).toBe('error');
    expect(o.text).toMatch(/Send at least one photo/);
  });
  it('counts photos per item', () => {
    expect(photoCountText(1)).toBe('1 photo');
    expect(photoCountText(3)).toBe('3 photos');
  });
  it('ignores a count read for another task', () => {
    expect(uploadCountFor({ taskId: 'a', n: 2 }, 'a')).toBe(2);
    expect(uploadCountFor({ taskId: 'a', n: 2 }, 'b')).toBeNull();
    expect(uploadCountFor(null, 'a')).toBeNull();
    expect(uploadCountFor({ taskId: 'a', n: 2 }, null)).toBeNull();
  });
});
