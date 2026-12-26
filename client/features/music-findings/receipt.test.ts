import { expect, it } from 'vitest'
import { wrapReceiptText } from './receipt'

const measure = (text: string) => Array.from(text).length

it('fits each line, preserving paragraphs and long unbroken text', () => {
  expect(wrapReceiptText('one two three\n\nabcdefghi', 5, measure))
    .toEqual(['one', 'two', 'three', '', 'abcde', 'fghi'])
  expect(wrapReceiptText('а'.repeat(600), 40, measure)).toEqual(Array(15).fill('а'.repeat(40)))
})

it('keeps joined emoji and combining marks intact when breaking an oversized word', () => {
  expect(wrapReceiptText('éé👩‍🎤', 2, measure)).toEqual(['é', 'é', '👩‍🎤'])
})
