
/********************************
 Google 搜索人机验证解决方案
 Quantumult X 优化版

 基于 alexchoi33 / NobyDa

 优化内容：
 1. 固定指定 Google 策略组
 2. 自动递归展开嵌套策略组
 3. 节点去重
 4. 最多5个节点并发测试
 5. 首个 HTTP 200 响应胜出
 6. 记录上次成功节点
 7. 优先测试上次成功节点
 8. 增加跨执行锁，防止重复扫描
 9. 全部失败后冷却10秒
 10. 保留原始响应作为失败回退
********************************/

const $ = new NobyDa_Tools();

// ==============================
// 基础配置
// ==============================

// 指定策略组
const TARGET_GROUPS = [
    'Google'
];

// 最大并发测试节点数量
const MAX_NODES = 5;

// 全部失败冷却时间
const COOLDOWN = 10000;

// 执行锁有效时间
const LOCK_TIMEOUT = 30000;

// 持久化数据 Key
const LOCK_KEY = 'Google_Test_Lock';
const FAIL_KEY = 'Google_Test_Cooldown';
const LAST_NODE_KEY = 'Google_Last_Success_Node';

// ==============================
// 偏好设置读写
// ==============================

const getPref = key => {
    return $.isQuanX ? $prefs.valueForKey(key) : null;
};

const setPref = (value, key) => {
    if ($.isQuanX) {
        $prefs.setValueForKey(String(value), key);
    }
};

const removePref = key => {
    if ($.isQuanX) {
        $prefs.removeValueForKey(key);
    }
};

// ==============================
// 获取 HTTP 状态码
// ==============================

const getStatus = response => {
    const raw = response.status || response.statusCode;
    const match = String(raw).match(/\b\d{3}\b/);
    return match ? Number(match[0]) : Number(raw);
};

// ==============================
// 主程序
// ==============================

!(async () => {

    const original = $response;

    // 原始请求已经成功，直接返回
    if (getStatus(original) === 200) {
        $done(original);
        return;
    }

    const now = Date.now();

    // ==============================
    // 检查失败冷却
    // ==============================

    const cooldownUntil = Number(
        getPref(FAIL_KEY) || 0
    );

    if (cooldownUntil > now) {
        console.log(
            '[INFO]: Google test cooldown'
        );

        $done(original);
        return;
    }

    // ==============================
    // 检查重复执行锁
    // ==============================

    let oldLock = {};

    try {
        oldLock = JSON.parse(
            getPref(LOCK_KEY) || '{}'
        );
    } catch (e) {
        oldLock = {};
    }

    if (oldLock.expires > now) {
        console.log(
            '[INFO]: Google test already running'
        );

        $done(original);
        return;
    }

    // 创建本轮执行锁
    const lockToken =
        `${now}_${Math.random()}`;

    const lockData = {
        token: lockToken,
        expires: now + LOCK_TIMEOUT
    };

    setPref(
        JSON.stringify(lockData),
        LOCK_KEY
    );

    let output = original;

    try {

        // ==============================
        // 获取策略组
        // ==============================

        const req = JSON.parse(
            JSON.stringify($request)
        );

        const policy = await $.policy();

        const groups = policy.groups || {};

        let selected = [];

        // ==============================
        // 递归展开指定策略组
        // ==============================

        if ($.isQuanX) {

            const expandGroup = (
                name,
                path = []
            ) => {

                const group = groups[name];

                // 具体节点
                if (!group) return [name];

                // 防止循环嵌套
                if (path.includes(name)) return [];

                const candidates =
                    group.candidates || [];

                return candidates.flatMap(n =>
                    expandGroup(
                        n,
                        [...path, name]
                    )
                );
            };

            // 只获取指定策略组内节点
            selected = [
                ...new Set(
                    TARGET_GROUPS.flatMap(name => {

                        if (!groups[name]) {
                            console.log(
                                `[WARN]: Group "${name}" not found`
                            );

                            return [];
                        }

                        return expandGroup(name);
                    })
                )
            ].filter(n =>
                n &&
                !['direct', 'proxy', 'reject'].includes(n) &&
                !groups[n]
            );

        } else {

            selected = [
                ...policy.group,
                ...policy.proxy
            ];
        }

        // ==============================
        // 节点去重及上次成功节点优先
        // ==============================

        selected = [...new Set(selected)];

        const lastNode = getPref(
            LAST_NODE_KEY
        );

        // 随机排列
        selected.sort(
            () => Math.random() - 0.5
        );

        // 上次成功节点排在第一位
        if (
            lastNode &&
            selected.includes(lastNode)
        ) {

            selected = [
                lastNode,
                ...selected.filter(
                    n => n !== lastNode
                )
            ];

            console.log(
                `[INFO]: Last successful node: ${lastNode}`
            );
        }

        // 最多测试5个节点
        selected = selected.slice(
            0,
            MAX_NODES
        );

        console.log(
            `[INFO]: Selected nodes:\n${JSON.stringify(selected, null, 2)}`
        );

        if (!selected.length) {
            throw new Error(
                'No available nodes in specified groups'
            );
        }

        // ==============================
        // 并发测试节点
        // ==============================

        const method = (
            req.method || 'GET'
        ).toLowerCase();

        const result = await Promise.any(

            selected.map(node =>

                new Promise((resolve, reject) => {

                    // 每个节点使用独立请求头
                    const headers = {
                        ...(req.headers || {})
                    };

                    // 保留原来的随机 Cookie 处理
                    if (headers['User-Agent']) {
                        headers.Cookie =
                            `${Math.random()}`;
                    }

                    if (headers['user-agent']) {
                        headers.cookie =
                            `${Math.random()}`;
                    }

                    $.http[method]({

                        ...req,

                        policy: node,
                        node: node,

                        opts: {
                            ...(req.opts || {}),
                            policy: node
                        },

                        headers

                    }).then(response => {

                        const status = getStatus(
                            response
                        );

                        // HTTP 200：节点胜出
                        if (status === 200) {

                            resolve({

                                policy: node,

                                body: {
                                    ...response,

                                    status: $.isQuanX
                                        ? 'HTTP/1.1 200'
                                        : 200
                                }

                            });

                        } else if (status === 429) {

                            console.log(
                                `[INFO]: Policy "${node}" need CAPTCHA`
                            );

                            reject(
                                new Error(
                                    `${node}: CAPTCHA`
                                )
                            );

                        } else {

                            console.log(
                                `[INFO]: Policy "${node}" HTTP ${status}`
                            );

                            reject(
                                new Error(
                                    `${node}: HTTP ${status}`
                                )
                            );
                        }

                    }).catch(error => {

                        console.log(
                            `[ERROR]: ${node}: ${error}`
                        );

                        reject(error);

                    });

                })

            )

        );

        // ==============================
        // 测试成功
        // ==============================

        output = result.body;

        // 记录成功节点名称
        setPref(
            result.policy,
            LAST_NODE_KEY
        );

        // 清除失败冷却
        removePref(FAIL_KEY);

        console.log(
            `[INFO]: Winning node: ${result.policy}`
        );

    } catch (error) {

        // ==============================
        // 全部测试失败
        // ==============================

        console.log(
            `[ERROR]: ${error.message || error}`
        );

        // 进入10秒冷却
        setPref(
            Date.now() + COOLDOWN,
            FAIL_KEY
        );

        // 保留原始响应
        output = original;

    } finally {

        // ==============================
        // 释放执行锁
        // ==============================

        let currentLock = {};

        try {
            currentLock = JSON.parse(
                getPref(LOCK_KEY) || '{}'
            );
        } catch (e) {
            currentLock = {};
        }

        // 只释放自己创建的锁
        if (
            currentLock.token === lockToken
        ) {
            removePref(LOCK_KEY);
        }
    }

    $done(output);

})().catch(error => {

    console.log(
        `[ERROR]: ${error.message || error}`
    );

    $done($response);

});


// ==================================
// NobyDa Tools
// ==================================

function NobyDa_Tools() {

    this.isLoon =
        typeof $loon !== 'undefined';

    this.isQuanX =
        typeof $configuration !== 'undefined';

    this.isSurge =
        typeof $environment !== 'undefined' &&
        $environment['surge-version'];

    this.isNode =
        typeof module !== 'undefined' &&
        !!module.exports;

    // HTTP 请求方法
    this.http = Object.fromEntries(

        [
            'GET',
            'POST',
            'PUT',
            'DELETE',
            'HEAD',
            'OPTIONS',
            'PATCH'
        ].map(m => [

            m.toLowerCase(),

            opts => {

                if (this.isQuanX) {

                    return new Promise(
                        (resolve, reject) => {

                            $task.fetch({
                                method: m,
                                ...opts

                            }).then(r => {

                                resolve({
                                    status: r.statusCode,
                                    headers: r.headers,
                                    body: r.body
                                });

                            }, e => reject(e.error));

                        }
                    );
                }

                if (
                    this.isSurge ||
                    this.isLoon ||
                    this.isNode
                ) {

                    return new Promise(
                        (resolve, reject) => {

                            const request = this.isNode
                                ? require('request')
                                : $httpClient;

                            request[m.toLowerCase()](
                                opts,
                                (e, r, b) => {

                                    if (e) {
                                        reject(e);
                                    } else {

                                        resolve({
                                            status:
                                                r.status ||
                                                r.statusCode,

                                            headers: r.headers,
                                            body: b
                                        });
                                    }
                                }
                            );

                        }
                    );
                }
            }

        ])

    );

    // 获取策略组
    this.policy = () => {

        if (this.isSurge) {

            return new Promise(r => {

                $httpAPI(
                    'GET',
                    'v1/policies',
                    null,
                    v => r({
                        proxy: v.proxies,
                        group: v['policy-groups']
                    })
                );

            });
        }

        if (this.isQuanX) {

            return new Promise(r => {

                $configuration.sendMessage({

                    action: 'get_customized_policy'

                }).then(b => {

                    const groups = b.ret || {};

                    r({

                        proxy: Object.keys(groups)
                            .reduce((t, i) => [

                                ...new Set([
                                    ...t,
                                    ...(groups[i].candidates || [])
                                ])

                            ], [])
                            .filter(v =>
                                !groups[v] &&
                                ![
                                    'direct',
                                    'proxy',
                                    'reject'
                                ].includes(v)
                            ),

                        group: Object.keys(groups),

                        groups: groups

                    });

                }, () => r({

                    proxy: [],
                    group: [],
                    groups: {}

                }));

            });
        }

        if (this.isLoon) {

            return new Promise(async r1 => {

                const config = JSON.parse(
                    $config.getConfig()
                );

                const groupData = await Promise.all(

                    config['all_policy_groups'].map(
                        i => new Promise(r2 => {

                            $config.getSubPolicies(
                                i,
                                b => r2(
                                    JSON.parse(b || '[]')
                                )
                            );

                        })
                    )

                );

                r1({

                    proxy: groupData.reduce(
                        (t, i) => [

                            ...new Set([
                                ...t,

                                ...i.filter(v =>
                                    v.type == 'node' &&
                                    !config[
                                        'all_buildin_nodes'
                                    ].includes(v.name)
                                ).map(n => n.name)

                            ])

                        ],
                        []
                    ),

                    group: config['all_policy_groups']

                });

            });
        }

    };

}
