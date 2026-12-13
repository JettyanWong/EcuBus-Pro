import { describe, it, expect } from 'vitest'
import { questionTarget } from '../src/renderer/src/views/uds/questionNavigation'

describe('question navigation', () => {
  const questions = [0, 200, 400, 600, 800]
  it('finds fifth question above its answer, then fourth', () => {
    expect(questionTarget(questions, 920, -1)).toBe(4)
    expect(questionTarget(questions, 800, -1)).toBe(3)
  })
  it('moves forward from an aligned question', () => {
    expect(questionTarget(questions, 600, 1)).toBe(4)
  })
  it('uses current viewport when between questions', () => {
    expect(questionTarget(questions, 530, -1)).toBe(2)
    expect(questionTarget(questions, 530, 1)).toBe(3)
  })
  it('stops at both endpoints', () => {
    expect(questionTarget(questions, 0, -1)).toBeNull()
    expect(questionTarget(questions, 800, 1)).toBeNull()
  })
  it('handles no questions and one question', () => {
    expect(questionTarget([], 100, -1)).toBeNull()
    expect(questionTarget([0], 10, -1)).toBe(0)
    expect(questionTarget([0], 0, 1)).toBeNull()
  })
  it('ignores subpixel alignment errors', () => {
    expect(questionTarget(questions, 600.5, -1)).toBe(2)
    expect(questionTarget(questions, 599.5, 1)).toBe(4)
  })
  it('supports rapid clicks before smooth scroll finishes', () => {
    expect(questionTarget(questions, 920, -1, 4)).toBe(3)
    expect(questionTarget(questions, 920, -1, 3)).toBe(2)
  })
  it('keeps direction at a browser-clamped endpoint', () => {
    expect(questionTarget(questions, 650, -1, 4)).toBe(3)
    expect(questionTarget(questions, 650, 1, 4)).toBeNull()
  })
  it('honors cursor boundaries', () => {
    expect(questionTarget(questions, 0, -1, 0)).toBeNull()
    expect(questionTarget(questions, 0, 1, 0)).toBe(1)
  })
  it('supports long histories', () => {
    const history = Array.from({ length: 10000 }, (_, i) => i * 100)
    expect(questionTarget(history, 900050, -1)).toBe(9000)
    expect(questionTarget(history, 900050, 1)).toBe(9001)
  })
})
