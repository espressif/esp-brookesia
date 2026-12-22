/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 */
#include "service_bridge.h"

#include "panel_entity_source.h"

void service_bridge_init(panel_entity_source *source)
{
    // MVP: the simulated source is owned by main(); no real protocol is wired.
    (void)source;
}
