import path from 'node:path'
import { Config } from '@remotion/cli/config'

// App CSS references root-relative assets such as /in-car/*.png; resolve them from the app's public directory.
Config.overrideWebpackConfig((config) => ({
  ...config,
  experiments: { ...config.experiments, lazyCompilation: false },
  resolve: { ...config.resolve, roots: [path.resolve(process.cwd(), 'public'), ...(config.resolve?.roots ?? [])] },
}))
Config.setChromiumOpenGlRenderer('angle')
Config.setConcurrency(2)
