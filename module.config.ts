export const moduleConfig = {
  "manifestVersion": 1,
  "version": "0.1.0",
  "provides": {
    "delivery": "1.0.0"
  },
  "optional": {
    "mind.memory": "^1.0.0"
  },
  "name": "notify",
  "description": "Tells the user things: budget (daily cap, quiet hours, digest), channel and recipient choice, delivery through registered channel modules.",
  "entry": "index.ts",
  "keepAlive": true,
  "effects": [],
  "admin": true,
  "uses": [
    "approvals.*",
    "activity.*",
    "mind.follow-up-authorized",
    "modules.list",
    "module-callback.describe",
    "module-callback.enqueue",
    "module-callback.invoke"
  ],
  "tools": [
    {
      "name": "settings",
      "agentTool": false,
      "description": "Read or update this notification app's private budget, quiet hours, timezone and digest time. Optional settings is a complete JSON settings object.",
      "visibility": [
        "owner"
      ],
      "idempotent": true,
      "output": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "version": {
                "const": 1
              },
              "sections": {
                "type": "array",
                "items": {
                  "type": "object"
                }
              },
              "values": {
                "type": "object"
              }
            },
            "required": [
              "version",
              "sections",
              "values"
            ]
          },
          {
            "type": "object",
            "properties": {
              "settings": {
                "type": "object",
                "properties": {
                  "dailyCap": {
                    "type": "integer"
                  },
                  "timezone": {
                    "type": "string"
                  },
                  "digestAt": {
                    "type": "string"
                  },
                  "quietHours": {
                    "anyOf": [
                      {
                        "type": "null"
                      },
                      {
                        "type": "object",
                        "properties": {
                          "start": {
                            "type": "string"
                          },
                          "end": {
                            "type": "string"
                          }
                        },
                        "required": [
                          "start",
                          "end"
                        ],
                        "additionalProperties": false
                      }
                    ]
                  }
                },
                "required": [
                  "dailyCap",
                  "timezone",
                  "digestAt",
                  "quietHours"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "settings"
            ],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "error": {
                "const": "invalid"
              },
              "message": {
                "type": "string"
              }
            },
            "required": [
              "error",
              "message"
            ],
            "additionalProperties": false
          }
        ]
      },
      "parameters": {
        "type": "object",
        "properties": {
          "settings": {
            "type": "string"
          },
          "action": {
            "type": "string",
            "enum": [
              "read",
              "write"
            ]
          },
          "values": {
            "type": "object",
            "properties": {},
            "additionalProperties": true
          }
        }
      }
    },
    {
      "name": "ui-settings",
      "agentTool": false,
      "description": "Read or save notification preferences from string form fields; uses the same owner authority and validation as settings.",
      "visibility": [
        "owner"
      ],
      "idempotent": true,
      "parameters": {
        "type": "object",
        "properties": {
          "form": {
            "type": "object",
            "properties": {
              "daily-cap": {
                "type": "string"
              },
              "timezone": {
                "type": "string"
              },
              "digest-at": {
                "type": "string"
              },
              "quiet-start": {
                "type": "string"
              },
              "quiet-end": {
                "type": "string"
              }
            },
            "required": [
              "daily-cap",
              "timezone",
              "digest-at",
              "quiet-start",
              "quiet-end"
            ],
            "additionalProperties": false
          }
        }
      },
      "output": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "settings": {
                "type": "object",
                "properties": {
                  "dailyCap": {
                    "type": "integer"
                  },
                  "timezone": {
                    "type": "string"
                  },
                  "digestAt": {
                    "type": "string"
                  },
                  "quietHours": {
                    "anyOf": [
                      {
                        "type": "null"
                      },
                      {
                        "type": "object",
                        "properties": {
                          "start": {
                            "type": "string"
                          },
                          "end": {
                            "type": "string"
                          }
                        },
                        "required": [
                          "start",
                          "end"
                        ],
                        "additionalProperties": false
                      }
                    ]
                  }
                },
                "required": [
                  "dailyCap",
                  "timezone",
                  "digestAt",
                  "quietHours"
                ],
                "additionalProperties": false
              },
              "form": {
                "type": "object",
                "properties": {
                  "daily-cap": {
                    "type": "string"
                  },
                  "timezone": {
                    "type": "string"
                  },
                  "digest-at": {
                    "type": "string"
                  },
                  "quiet-start": {
                    "type": "string"
                  },
                  "quiet-end": {
                    "type": "string"
                  }
                },
                "required": [
                  "daily-cap",
                  "timezone",
                  "digest-at",
                  "quiet-start",
                  "quiet-end"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "settings",
              "form"
            ],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "error": {
                "const": "invalid"
              },
              "message": {
                "type": "string"
              }
            },
            "required": [
              "error",
              "message"
            ],
            "additionalProperties": false
          }
        ]
      }
    },
    {
      "name": "activity",
      "contract": "delivery",
      "agentTool": false,
      "description": "User-facing activity history from governed audit facts; owns wording, grouping and scan policy.",
      "visibility": [
        "kernel",
        "owner"
      ],
      "idempotent": true,
      "parameters": {
        "type": "object",
        "properties": {
          "module": {
            "type": "string"
          },
          "before": {
            "type": "string"
          },
          "limit": {
            "type": "number"
          }
        }
      },
      "output": {
        "type": "object",
        "properties": {
          "items": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "id": {
                  "type": "string"
                },
                "at": {
                  "type": "string"
                },
                "kind": {
                  "type": "string"
                },
                "module": {
                  "type": [
                    "string",
                    "null"
                  ]
                },
                "text": {
                  "type": "string"
                },
                "session": {
                  "type": "object",
                  "properties": {
                    "id": {
                      "type": "string"
                    },
                    "source": {
                      "type": "string",
                      "enum": [
                        "reflect",
                        "build"
                      ]
                    }
                  },
                  "required": [
                    "id",
                    "source"
                  ],
                  "additionalProperties": false
                }
              },
              "required": [
                "id",
                "at",
                "kind",
                "module",
                "text"
              ],
              "additionalProperties": false
            }
          },
          "before": {
            "type": [
              "string",
              "null"
            ]
          }
        },
        "required": [
          "items",
          "before"
        ],
        "additionalProperties": false
      }
    },
    {
      "name": "send",
      "contract": "delivery",
      "agentTool": false,
      "policy": "ask",
      "description": "Queue a notification for the user. The budget decides now, digest or web; a repeated key is dropped.",
      "visibility": [
        "modules",
        "kernel"
      ],
      "idempotent": true,
      "output": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "id": {
                "type": "string"
              },
              "status": {
                "type": "string"
              },
              "duplicate": {
                "type": "boolean"
              }
            },
            "required": [
              "id",
              "status",
              "duplicate"
            ],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "error": {
                "enum": [
                  "invalid",
                  "unavailable"
                ]
              },
              "reason": {
                "enum": [
                  "digest",
                  "daily-cap",
                  "quiet-hours",
                  "web-only",
                  "channel-unavailable"
                ]
              },
              "message": {
                "type": "string"
              }
            },
            "required": [
              "error",
              "message"
            ],
            "additionalProperties": false
          }
        ]
      },
      "parameters": {
        "type": "object",
        "required": [
          "key",
          "level",
          "title",
          "body"
        ],
        "properties": {
          "key": {
            "type": "string",
            "description": "Idempotency key, derived from what is being reported"
          },
          "level": {
            "type": "string",
            "enum": [
              "now",
              "digest",
              "web"
            ]
          },
          "title": {
            "type": "string"
          },
          "body": {
            "type": "string"
          },
          "format": {
            "type": "string",
            "enum": [
              "text",
              "markdown"
            ],
            "description": "Body format; omitted means text. Markdown body over 4000 or title over 200 UTF-16 code units is rejected, never truncated."
          },
          "module": {
            "type": "string",
            "description": "Chrona only: the app (module id) this is about"
          },
          "app": {
            "type": "string",
            "description": "Chrona only: the app's name"
          },
          "session": {
            "type": "string",
            "description": "Conversation to link to"
          },
          "approval": {
            "type": "string",
            "description": "Chrona only: open approval this asks about"
          },
          "scoped": {
            "type": "boolean"
          },
          "urgent": {
            "type": "boolean"
          },
          "responds": {
            "type": "boolean",
            "description": "Answers something the user asked: no cap or quiet hours"
          },
          "followUpSource": {
            "type": "string"
          },
          "followUpHours": {
            "type": "integer"
          },
          "recipient": {
            "type": "string",
            "description": "Channel recipient to pin the message to"
          }
        }
      }
    },
    {
      "name": "receipt-status",
      "contract": "delivery",
      "agentTool": false,
      "description": "Read the current delivery status of the caller's notification by its original send key.",
      "visibility": [
        "modules"
      ],
      "readOnly": true,
      "idempotent": true,
      "retainInput": false,
      "parameters": {
        "type": "object",
        "required": [
          "key"
        ],
        "properties": {
          "key": {
            "type": "string"
          },
          "id": {
            "type": "string"
          }
        }
      },
      "output": {
        "type": "object",
        "required": [
          "id",
          "status",
          "sentAt",
          "lastError"
        ],
        "properties": {
          "id": {
            "type": [
              "string",
              "null"
            ]
          },
          "status": {
            "type": "string"
          },
          "sentAt": {
            "type": [
              "string",
              "null"
            ]
          },
          "lastError": {
            "type": [
              "string",
              "null"
            ]
          }
        },
        "additionalProperties": false
      }
    },
    {
      "name": "channel",
      "contract": "delivery",
      "agentCallable": false,
      "agentTool": false,
      "description": "Register the caller's mounted delivery and optional status callbacks. Channel names belong to the registering module.",
      "visibility": [
        "modules"
      ],
      "idempotent": true,
      "output": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "ready": {
                "type": "boolean"
              }
            },
            "required": [
              "ready"
            ],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "ignored": {
                "type": "boolean"
              }
            },
            "required": [
              "ignored"
            ],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "error": {
                "type": "string"
              },
              "message": {
                "type": "string"
              }
            },
            "required": [
              "error",
              "message"
            ],
            "additionalProperties": false
          }
        ]
      },
      "parameters": {
        "type": "object",
        "required": [
          "channel",
          "tool",
          "ready",
          "at"
        ],
        "properties": {
          "channel": {
            "type": "string"
          },
          "tool": {
            "type": "string",
            "description": "Local tool name, without a module prefix"
          },
          "callbackId": {
            "type": "string"
          },
          "statusCallbackId": {
            "type": "string"
          },
          "ready": {
            "type": "boolean"
          },
          "approvalCapable": {
            "type": "boolean"
          },
          "requestAccess": {
            "type": "boolean",
            "description": "Ask the owner to authorize this bound channel for notifications and approvals"
          },
          "followUpCapable": {
            "type": "boolean"
          },
          "binding": {
            "type": "string"
          },
          "at": {
            "type": "string"
          }
        }
      }
    },
    {
      "name": "routing",
      "agentTool": false,
      "description": "Read or update notification routing. Use in_app for Web. To request channel access again, first read routing with no arguments, then pass the returned channel name as retryAccess and its receiveRevision. For QQ, use chrona_qqbot. The user still decides the new approval.",
      "visibility": [
        "owner"
      ],
      "parameters": {
        "type": "object",
        "properties": {
          "primary": {
            "type": "string"
          },
          "allowApprovals": {
            "type": "boolean"
          },
          "approvalRevision": {
            "type": "string"
          },
          "receiveChannel": {
            "type": "string"
          },
          "allowReceiving": {
            "type": "boolean"
          },
          "receiveRevision": {
            "type": "string"
          },
          "retryAccess": {
            "type": "string"
          }
        }
      },
      "output": {
        "anyOf": [
          {
            "type": "object",
            "required": [
              "primary",
              "channels",
              "approvalRevision",
              "approvalsAllowed"
            ],
            "properties": {
              "primary": {
                "type": "string"
              },
              "approvalRevision": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "approvalsAllowed": {
                "type": "boolean"
              },
              "channels": {
                "type": "array",
                "items": {
                  "type": "object",
                  "required": [
                    "name",
                    "moduleId",
                    "ready",
                    "receiving",
                    "receiveRevision"
                  ],
                  "properties": {
                    "name": {
                      "type": "string"
                    },
                    "moduleId": {
                      "type": "string"
                    },
                    "ready": {
                      "type": "boolean"
                    },
                    "receiving": {
                      "type": "boolean"
                    },
                    "receiveRevision": {
                      "type": "string"
                    }
                  },
                  "additionalProperties": false
                }
              }
            },
            "additionalProperties": false
          },
          {
            "type": "object",
            "required": [
              "error",
              "message"
            ],
            "properties": {
              "error": {
                "enum": [
                  "invalid",
                  "forbidden"
                ]
              },
              "message": {
                "type": "string"
              }
            },
            "additionalProperties": false
          }
        ]
      }
    },
    {
      "name": "approval-access",
      "contract": "delivery",
      "agentTool": false,
      "description": "Check whether this exact caller is the user-authorized approval channel.",
      "visibility": [
        "modules"
      ],
      "readOnly": true,
      "parameters": {
        "type": "object",
        "required": [
          "channel",
          "binding"
        ],
        "properties": {
          "channel": {
            "type": "string"
          },
          "binding": {
            "type": "string"
          }
        }
      },
      "output": {
        "type": "object",
        "required": [
          "allowed"
        ],
        "properties": {
          "allowed": {
            "type": "boolean"
          }
        },
        "additionalProperties": false
      }
    },
    {
      "name": "follow-up-access",
      "contract": "delivery",
      "agentTool": false,
      "description": "Verify the receiving grant and exact route of a queued original-conversation follow-up. Only its channel may query it.",
      "visibility": [
        "modules"
      ],
      "readOnly": true,
      "parameters": {
        "type": "object",
        "properties": {
          "key": {
            "type": "string"
          }
        },
        "required": [
          "key"
        ]
      },
      "output": {
        "type": "object",
        "properties": {
          "allowed": {
            "type": "boolean"
          }
        },
        "required": [
          "allowed"
        ],
        "additionalProperties": false
      }
    },
    {
      "name": "follow-up-status",
      "contract": "delivery",
      "agentTool": false,
      "description": "Read the caller's original conversation notification delivery receipt by its request key.",
      "visibility": [
        "modules"
      ],
      "idempotent": true,
      "retainInput": false,
      "parameters": {
        "type": "object",
        "required": [
          "key"
        ],
        "properties": {
          "key": {
            "type": "string"
          }
        }
      },
      "output": {
        "type": "object",
        "required": [
          "receipt",
          "acceptedAt",
          "reply",
          "coveredThrough",
          "status"
        ],
        "properties": {
          "receipt": {
            "type": [
              "string",
              "null"
            ]
          },
          "acceptedAt": {
            "type": [
              "string",
              "null"
            ]
          },
          "coveredThrough": {
            "type": [
              "string",
              "null"
            ]
          },
          "coverageGap": {
            "type": "boolean"
          },
          "reply": {
            "anyOf": [
              {
                "type": "null"
              },
              {
                "type": "object",
                "properties": {
                  "value": {
                    "type": "string",
                    "enum": [
                      "start",
                      "pause",
                      "cancel"
                    ]
                  },
                  "receivedAt": {
                    "type": "string"
                  }
                },
                "required": [
                  "value",
                  "receivedAt"
                ],
                "additionalProperties": false
              }
            ]
          },
          "status": {
            "type": "string"
          }
        },
        "additionalProperties": false
      }
    },
    {
      "name": "approval-decision",
      "contract": "delivery",
      "agentCallable": false,
      "agentTool": false,
      "description": "Forward a one-time owner decision from the authorized channel and account to the kernel.",
      "visibility": [
        "modules"
      ],
      "parameters": {
        "type": "object",
        "required": [
          "channel",
          "binding",
          "approval",
          "decision"
        ],
        "properties": {
          "channel": {
            "type": "string"
          },
          "binding": {
            "type": "string"
          },
          "approval": {
            "type": "string"
          },
          "decision": {
            "type": "string",
            "enum": [
              "approve",
              "deny"
            ]
          }
        }
      },
      "output": {
        "type": "object",
        "required": [
          "status"
        ],
        "properties": {
          "status": {
            "enum": [
              "resolved",
              "forbidden",
              "ambiguous",
              "missing"
            ]
          },
          "title": {
            "type": "string"
          }
        },
        "additionalProperties": false
      }
    },
    {
      "name": "list",
      "contract": "delivery",
      "description": "Recent notifications, newest first. Set failedOnly to match the failed count, including uncertain deliveries.",
      "visibility": [
        "kernel",
        "owner"
      ],
      "idempotent": true,
      "output": {
        "type": "object",
        "properties": {
          "items": {
            "type": "array",
            "items": {
              "type": "object",
              "properties": {
                "id": {
                  "type": "string"
                },
                "moduleId": {
                  "type": [
                    "string",
                    "null"
                  ]
                },
                "sessionId": {
                  "type": [
                    "string",
                    "null"
                  ]
                },
                "level": {
                  "type": "string"
                },
                "channel": {
                  "type": [
                    "string",
                    "null"
                  ]
                },
                "status": {
                  "type": "string"
                },
                "title": {
                  "type": "string"
                },
                "body": {
                  "type": "string"
                },
                "format": {
                  "type": "string",
                  "enum": [
                    "text",
                    "markdown"
                  ]
                },
                "link": {
                  "type": [
                    "string",
                    "null"
                  ]
                },
                "attempts": {
                  "type": "integer"
                },
                "lastError": {
                  "type": [
                    "string",
                    "null"
                  ]
                },
                "createdAt": {
                  "type": "string"
                },
                "sentAt": {
                  "type": [
                    "string",
                    "null"
                  ]
                },
                "feedback": {
                  "type": [
                    "string",
                    "null"
                  ]
                }
              },
              "required": [
                "id",
                "moduleId",
                "sessionId",
                "level",
                "channel",
                "status",
                "title",
                "body",
                "format",
                "link",
                "attempts",
                "lastError",
                "createdAt",
                "sentAt",
                "feedback"
              ],
              "additionalProperties": false
            }
          }
        },
        "required": [
          "items"
        ],
        "additionalProperties": false
      },
      "parameters": {
        "type": "object",
        "properties": {
          "limit": {
            "type": "number"
          },
          "failedOnly": {
            "type": "boolean"
          }
        }
      }
    },
    {
      "name": "counts",
      "description": "Read-only notification counts: queued includes queued/sending; failed includes failed/uncertain. Does not refresh the channel directory.",
      "visibility": [
        "owner"
      ],
      "idempotent": true,
      "sideEffects": [],
      "output": {
        "type": "object",
        "properties": {
          "queued": {
            "type": "integer"
          },
          "failed": {
            "type": "integer"
          }
        },
        "required": [
          "queued",
          "failed"
        ],
        "additionalProperties": false
      },
      "parameters": {
        "type": "object"
      }
    },
    {
      "name": "status",
      "contract": "delivery",
      "description": "Channel readiness and queue counts.",
      "visibility": [
        "kernel",
        "owner"
      ],
      "idempotent": true,
      "output": {
        "type": "object",
        "properties": {
          "chat": {
            "type": "object",
            "properties": {
              "channel": {
                "type": "string"
              },
              "bound": {
                "type": "boolean"
              },
              "sentToday": {
                "type": "integer"
              }
            },
            "required": [
              "channel",
              "bound",
              "sentToday"
            ],
            "additionalProperties": false
          },
          "queued": {
            "type": "integer"
          },
          "failed": {
            "type": "integer"
          }
        },
        "required": [
          "chat",
          "queued",
          "failed"
        ],
        "additionalProperties": false
      },
      "parameters": {
        "type": "object"
      }
    },
    {
      "name": "feedback",
      "contract": "delivery",
      "agentTool": false,
      "description": "The user's feedback on a notification.",
      "visibility": [
        "kernel",
        "owner"
      ],
      "output": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "notification": {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string"
                  },
                  "moduleId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "sessionId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "level": {
                    "type": "string"
                  },
                  "channel": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "status": {
                    "type": "string"
                  },
                  "title": {
                    "type": "string"
                  },
                  "body": {
                    "type": "string"
                  },
                  "format": {
                    "type": "string",
                    "enum": [
                      "text",
                      "markdown"
                    ]
                  },
                  "link": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "attempts": {
                    "type": "integer"
                  },
                  "lastError": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "createdAt": {
                    "type": "string"
                  },
                  "sentAt": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "feedback": {
                    "type": [
                      "string",
                      "null"
                    ]
                  }
                },
                "required": [
                  "id",
                  "moduleId",
                  "sessionId",
                  "level",
                  "channel",
                  "status",
                  "title",
                  "body",
                  "format",
                  "link",
                  "attempts",
                  "lastError",
                  "createdAt",
                  "sentAt",
                  "feedback"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "notification"
            ],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "error": {
                "type": "string"
              },
              "message": {
                "type": "string"
              }
            },
            "required": [
              "error",
              "message"
            ],
            "additionalProperties": false
          }
        ]
      },
      "parameters": {
        "type": "object",
        "required": [
          "id",
          "feedback"
        ],
        "properties": {
          "id": {
            "type": "string"
          },
          "feedback": {
            "type": "string",
            "enum": [
              "useful",
              "not_useful"
            ]
          }
        }
      }
    },
    {
      "name": "retry",
      "contract": "delivery",
      "agentTool": false,
      "description": "Queue a failed notification again.",
      "visibility": [
        "kernel",
        "owner"
      ],
      "output": {
        "anyOf": [
          {
            "type": "object",
            "properties": {
              "notification": {
                "type": "object",
                "properties": {
                  "id": {
                    "type": "string"
                  },
                  "moduleId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "sessionId": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "level": {
                    "type": "string"
                  },
                  "channel": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "status": {
                    "type": "string"
                  },
                  "title": {
                    "type": "string"
                  },
                  "body": {
                    "type": "string"
                  },
                  "format": {
                    "type": "string",
                    "enum": [
                      "text",
                      "markdown"
                    ]
                  },
                  "link": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "attempts": {
                    "type": "integer"
                  },
                  "lastError": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "createdAt": {
                    "type": "string"
                  },
                  "sentAt": {
                    "type": [
                      "string",
                      "null"
                    ]
                  },
                  "feedback": {
                    "type": [
                      "string",
                      "null"
                    ]
                  }
                },
                "required": [
                  "id",
                  "moduleId",
                  "sessionId",
                  "level",
                  "channel",
                  "status",
                  "title",
                  "body",
                  "format",
                  "link",
                  "attempts",
                  "lastError",
                  "createdAt",
                  "sentAt",
                  "feedback"
                ],
                "additionalProperties": false
              }
            },
            "required": [
              "notification"
            ],
            "additionalProperties": false
          },
          {
            "type": "object",
            "properties": {
              "error": {
                "type": "string"
              },
              "message": {
                "type": "string"
              }
            },
            "required": [
              "error",
              "message"
            ],
            "additionalProperties": false
          }
        ]
      },
      "parameters": {
        "type": "object",
        "required": [
          "id"
        ],
        "properties": {
          "id": {
            "type": "string"
          }
        }
      }
    }
  ],
  "data": {
    "schema": 2,
    "migrate": "migrate.ts"
  },
  "tests": [
    "test.ts",
    "format-test.ts"
  ],
  "metadata": {
    "schema": 1,
    "title": "Notifications",
    "titleZh": "通知",
    "description": "统一管理通知、免打扰时段和投递渠道。",
    "descriptionEn": "Manage notifications, quiet hours, and delivery channels.",
    "category": "Productivity",
    "categoryZh": "效率工具",
    "icon": "bell"
  }
};
