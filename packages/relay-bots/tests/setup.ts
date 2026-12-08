// 测试不读开发者本机的 git 全局配置（慢，而且会让结果随机器变）
process.env.GIT_CONFIG_GLOBAL = '/dev/null'
process.env.GIT_CONFIG_NOSYSTEM = '1'
