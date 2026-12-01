import { defineConfig, mergeConfig } from 'vitest/config'
import base from '../vitest.config'

// Instrumented code runs the DSP replay tests far slower than the 5 s default allows.
export default mergeConfig(base, defineConfig({ test: { testTimeout: 60_000 } }))
