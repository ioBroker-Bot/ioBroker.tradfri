import {
    DeviceManagement,
    type ActionContext,
    type DeviceDetails,
    type DeviceInfo,
    type DeviceLoadContext,
    type DeviceRefreshResponse,
    type InstanceDetails,
    type JsonFormSchema,
} from '@iobroker/dm-utils';
import { AccessoryTypes } from 'node-tradfri-client';

import { addVirtualGroup, deleteVirtualGroup, editVirtualGroup } from '../modules/groups';
import { session as $ } from '../modules/session';
import { calcGroupName, calcObjName } from './iobroker-objects';
import type { VirtualGroup } from './virtual-group';

/**
 * The virtual groups in the device manager of the admin (tab "Virtual groups" of the instance settings).
 *
 * This replaces the "Groups" tab of the old React settings page. Like there, every change is applied
 * immediately and uses the same code as the `addVirtualGroup`, `editVirtualGroup` and `deleteVirtualGroup` messages.
 */

/** Devices that can be put into a virtual group */
const GROUPABLE_TYPES = [
    AccessoryTypes.lightbulb,
    AccessoryTypes.plug,
    AccessoryTypes.blind,
    AccessoryTypes.airPurifier,
];

/** Material icon "workspaces" as SVG: the admin draws it inline and colors it like the text */
const GROUP_ICON = `data:image/svg+xml;base64,${Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><path d="M6 13c-2.2 0-4 1.8-4 4s1.8 4 4 4 4-1.8 4-4-1.8-4-4-4m6-10C9.8 3 8 4.8 8 7s1.8 4 4 4 4-1.8 4-4-1.8-4-4-4m6 10c-2.2 0-4 1.8-4 4s1.8 4 4 4 4-1.8 4-4-1.8-4-4-4"/></svg>',
).toString('base64')}`;

const T = {
    virtualGroup: {
        en: 'Virtual group',
        de: 'Virtuelle Gruppe',
        ru: 'Виртуальная группа',
        pt: 'Grupo virtual',
        nl: 'Virtuele groep',
        fr: 'Groupe virtuel',
        it: 'Gruppo virtuale',
        es: 'Grupo virtual',
        pl: 'Grupa wirtualna',
        uk: 'Віртуальна група',
        'zh-cn': '虚拟组',
    },
    addGroup: {
        en: 'Add virtual group',
        de: 'Virtuelle Gruppe hinzufügen',
        ru: 'Добавить виртуальную группу',
        pt: 'Adicionar grupo virtual',
        nl: 'Virtuele groep toevoegen',
        fr: 'Ajouter un groupe virtuel',
        it: 'Aggiungi gruppo virtuale',
        es: 'Añadir grupo virtual',
        pl: 'Dodaj grupę wirtualną',
        uk: 'Додати віртуальну групу',
        'zh-cn': '添加虚拟组',
    },
    editGroup: {
        en: 'Edit virtual group',
        de: 'Virtuelle Gruppe bearbeiten',
        ru: 'Изменить виртуальную группу',
        pt: 'Editar grupo virtual',
        nl: 'Virtuele groep bewerken',
        fr: 'Modifier le groupe virtuel',
        it: 'Modifica gruppo virtuale',
        es: 'Editar grupo virtual',
        pl: 'Edytuj grupę wirtualną',
        uk: 'Редагувати віртуальну групу',
        'zh-cn': '编辑虚拟组',
    },
    deleteGroup: {
        en: 'Delete virtual group',
        de: 'Virtuelle Gruppe löschen',
        ru: 'Удалить виртуальную группу',
        pt: 'Excluir grupo virtual',
        nl: 'Virtuele groep verwijderen',
        fr: 'Supprimer le groupe virtuel',
        it: 'Elimina gruppo virtuale',
        es: 'Eliminar grupo virtual',
        pl: 'Usuń grupę wirtualną',
        uk: 'Видалити віртуальну групу',
        'zh-cn': '删除虚拟组',
    },
    deleteConfirm: {
        en: 'Delete this virtual group with all its states?',
        de: 'Diese virtuelle Gruppe mit allen ihren Zuständen löschen?',
        ru: 'Удалить эту виртуальную группу со всеми её состояниями?',
        pt: 'Excluir este grupo virtual com todos os seus estados?',
        nl: 'Deze virtuele groep met al haar states verwijderen?',
        fr: 'Supprimer ce groupe virtuel avec tous ses états ?',
        it: 'Eliminare questo gruppo virtuale con tutti i suoi stati?',
        es: '¿Eliminar este grupo virtual con todos sus estados?',
        pl: 'Usunąć tę grupę wirtualną ze wszystkimi jej stanami?',
        uk: 'Видалити цю віртуальну групу з усіма її станами?',
        'zh-cn': '删除此虚拟组及其所有状态？',
    },
    name: {
        en: 'Name',
        de: 'Name',
        ru: 'Имя',
        pt: 'Nome',
        nl: 'Naam',
        fr: 'Nom',
        it: 'Nome',
        es: 'Nombre',
        pl: 'Nazwa',
        uk: "Ім'я",
        'zh-cn': '名称',
    },
    devices: {
        en: 'Devices',
        de: 'Geräte',
        ru: 'Устройства',
        pt: 'Dispositivos',
        nl: 'Apparaten',
        fr: 'Appareils',
        it: 'Dispositivi',
        es: 'Dispositivos',
        pl: 'Urządzenia',
        uk: 'Пристрої',
        'zh-cn': '设备',
    },
    noDevices: {
        en: 'No devices received from the gateway yet. Is the adapter connected?',
        de: 'Vom Gateway wurden noch keine Geräte empfangen. Ist der Adapter verbunden?',
        ru: 'От шлюза ещё не получено ни одного устройства. Подключён ли адаптер?',
        pt: 'Ainda não foram recebidos dispositivos do gateway. O adaptador está conectado?',
        nl: 'Er zijn nog geen apparaten van de gateway ontvangen. Is de adapter verbonden?',
        fr: "Aucun appareil n'a encore été reçu de la passerelle. L'adaptateur est-il connecté ?",
        it: "Nessun dispositivo ricevuto finora dal gateway. L'adattatore è connesso?",
        es: 'Todavía no se ha recibido ningún dispositivo de la pasarela. ¿Está conectado el adaptador?',
        pl: 'Nie otrzymano jeszcze żadnych urządzeń z bramki. Czy adapter jest połączony?',
        uk: 'Від шлюзу ще не отримано жодного пристрою. Чи підключено адаптер?',
        'zh-cn': '尚未从网关收到任何设备。适配器是否已连接？',
    },
    noMembers: {
        en: 'This group does not contain any devices yet.',
        de: 'Diese Gruppe enthält noch keine Geräte.',
        ru: 'В этой группе пока нет устройств.',
        pt: 'Este grupo ainda não contém dispositivos.',
        nl: 'Deze groep bevat nog geen apparaten.',
        fr: 'Ce groupe ne contient encore aucun appareil.',
        it: 'Questo gruppo non contiene ancora dispositivi.',
        es: 'Este grupo todavía no contiene dispositivos.',
        pl: 'Ta grupa nie zawiera jeszcze żadnych urządzeń.',
        uk: 'Ця група ще не містить жодного пристрою.',
        'zh-cn': '此组尚未包含任何设备。',
    },
    unknownDevice: {
        en: 'unknown device',
        de: 'unbekanntes Gerät',
        ru: 'неизвестное устройство',
        pt: 'dispositivo desconhecido',
        nl: 'onbekend apparaat',
        fr: 'appareil inconnu',
        it: 'dispositivo sconosciuto',
        es: 'dispositivo desconocido',
        pl: 'nieznane urządzenie',
        uk: 'невідомий пристрій',
        'zh-cn': '未知设备',
    },
    objectId: {
        en: 'Object ID',
        de: 'Objekt-ID',
        ru: 'ID объекта',
        pt: 'ID do objeto',
        nl: 'Object-ID',
        fr: "ID d'objet",
        it: 'ID oggetto',
        es: 'ID de objeto',
        pl: 'ID obiektu',
        uk: "ID об'єкта",
        'zh-cn': '对象 ID',
    },
} satisfies Record<string, ioBroker.Translated>;

interface GroupFormData {
    name?: string;
    deviceIDs?: string[];
}

export class TradfriDeviceManagement extends DeviceManagement {
    protected getInstanceInfo(): InstanceDetails {
        return {
            apiVersion: 'v3',
            identifierLabel: T.objectId,
            actions: [
                {
                    id: 'add',
                    icon: 'add',
                    title: T.addGroup,
                    description: T.addGroup,
                    handler: (context: ActionContext) => this.onAddGroup(context),
                },
            ],
        };
    }

    protected loadDevices(context: DeviceLoadContext<string>): void {
        const groups = Object.values($.virtualGroups).sort((a, b) => a.instanceId - b.instanceId);
        context.setTotalDevices(groups.length);
        for (const group of groups) {
            context.addDevice(this.getInfo(group));
        }
    }

    protected getDeviceDetails(id: string): DeviceDetails<string> | null {
        const group = $.virtualGroups[id];
        if (!group) {
            return null;
        }
        const items: JsonFormSchema['items'] = {};
        for (const deviceId of group.deviceIDs || []) {
            const accessory = $.devices[deviceId];
            items[`_device${deviceId}`] = {
                type: 'staticInfo',
                label: accessory ? calcObjName(accessory) : `${deviceId}`,
                data: accessory ? accessory.name : T.unknownDevice.en,
                xs: 12,
            };
        }
        if (!Object.keys(items).length) {
            items._empty = { type: 'staticText', text: T.noMembers, xs: 12 };
        }
        return {
            id,
            schema: {
                type: 'panel',
                items: {
                    _header: { type: 'header', text: T.devices, size: 5, xs: 12 },
                    ...items,
                },
            },
        };
    }

    private getInfo(group: VirtualGroup): DeviceInfo<string> {
        return {
            id: String(group.instanceId),
            identifier: calcGroupName(group),
            name: group.name || `virtual group ${group.instanceId}`,
            icon: GROUP_ICON,
            model: T.virtualGroup,
            hasDetails: true,
            actions: [
                {
                    id: 'edit',
                    icon: 'edit',
                    description: T.editGroup,
                    handler: (deviceId: string, context: ActionContext) => this.onEditGroup(deviceId, context),
                },
                {
                    id: 'delete',
                    icon: 'delete',
                    description: T.deleteGroup,
                    confirmation: T.deleteConfirm,
                    handler: (deviceId: string) => this.onDeleteGroup(deviceId),
                },
            ],
        };
    }

    /** The form to edit the name and the devices of a group */
    private getGroupForm(selectedIds: string[]): JsonFormSchema {
        const options = Object.values($.devices)
            .filter(accessory => GROUPABLE_TYPES.includes(accessory.type))
            .map(accessory => ({
                value: String(accessory.instanceId),
                label: `${accessory.name} (${calcObjName(accessory)})`,
            }))
            .sort((a, b) => a.label.localeCompare(b.label));
        // Keep the devices that the gateway did not report (yet), otherwise saving would remove them
        for (const id of selectedIds) {
            if (!options.find(option => option.value === id)) {
                options.push({ value: id, label: `${id} (${T.unknownDevice.en})` });
            }
        }

        const items: JsonFormSchema['items'] = {
            name: { type: 'text', label: T.name, maxLength: 100, xs: 12 },
        };
        if (options.length) {
            items.deviceIDs = {
                type: 'select',
                label: T.devices,
                multiple: true,
                noTranslation: true,
                options,
                xs: 12,
            };
        } else {
            items._noDevices = { type: 'staticText', text: T.noDevices, xs: 12 };
        }
        return { type: 'panel', items };
    }

    private async onAddGroup(context: ActionContext): Promise<{ refresh: boolean }> {
        const nextID = Math.max(0, ...Object.keys($.virtualGroups).map(k => +k)) + 1;
        const result = (await context.showForm(this.getGroupForm([]), {
            data: { name: `virtual group ${nextID}`, deviceIDs: [] },
            title: T.addGroup,
        })) as GroupFormData | undefined;
        if (!result) {
            return { refresh: false };
        }
        const name = typeof result.name === 'string' ? result.name.trim() : '';
        const deviceIDs = (result.deviceIDs || []).map(d => parseInt(d, 10)).filter(d => !isNaN(d));
        addVirtualGroup(name || undefined, deviceIDs);
        return { refresh: true };
    }

    private async onEditGroup(deviceId: string, context: ActionContext): Promise<DeviceRefreshResponse<string>> {
        const group = $.virtualGroups[deviceId];
        if (!group) {
            return { refresh: 'devices' };
        }
        const selectedIds = (group.deviceIDs || []).map(id => String(id));
        const result = (await context.showForm(this.getGroupForm(selectedIds), {
            data: { name: group.name || '', deviceIDs: selectedIds },
            title: T.editGroup,
        })) as GroupFormData | undefined;
        if (!result) {
            return { refresh: 'none' };
        }
        editVirtualGroup(group, {
            name: typeof result.name === 'string' ? result.name.trim() : undefined,
            deviceIDs: result.deviceIDs,
        });
        return { refresh: 'devices' };
    }

    private async onDeleteGroup(deviceId: string): Promise<DeviceRefreshResponse<string>> {
        const group = $.virtualGroups[deviceId];
        if (group) {
            await deleteVirtualGroup(group);
        }
        return { refresh: 'devices' };
    }
}
