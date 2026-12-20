import { NeedsSpecError } from '../types'
import type { AdapterCapabilities, SupplierAdapter } from './types'

/**
 * McKesson Web Services / Hub API. Interface and settings only: McKesson must approve the
 * integration and supply documentation, a test environment and credentials per pharmacy.
 * See docs/ordering/mckesson-request.md. No endpoint, field or auth scheme is invented.
 */
export const mckessonDirectAdapter: SupplierAdapter = {
  key: 'mckesson-direct',
  capabilities(): AdapterCapabilities {
    return {
      key: 'mckesson-direct',
      label: 'McKesson direct (Web Services / Hub API)',
      status: 'NEEDS_SPEC',
      statusDetail:
        'Requires McKesson integration approval. See docs/ordering/mckesson-request.md.',
      canSend: false,
      canCheckStatus: false,
      canFetchInvoices: false,
      canFetchCatalogue: false,
      requiresLicenceForControlled: true,
      warnings: []
    }
  },
  buildOrder() {
    throw new NeedsSpecError('McKesson Web Services / Hub API order message')
  },
  async send() {
    throw new NeedsSpecError('McKesson Web Services / Hub API')
  },
  async checkStatus() {
    throw new NeedsSpecError('McKesson Web Services / Hub API')
  },
  async fetchInvoices() {
    throw new NeedsSpecError('McKesson Web Services / Hub API')
  },
  async fetchCatalogue() {
    throw new NeedsSpecError('McKesson Web Services / Hub API')
  }
}
