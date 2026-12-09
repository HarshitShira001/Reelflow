import { Config } from '@remotion/bundler';

Config.setEntryPoint('./src/video/composition.jsx');
Config.setOverwriteOutput(true);
Config.setChromiumOpenGlRenderer('angle');

export default Config;
